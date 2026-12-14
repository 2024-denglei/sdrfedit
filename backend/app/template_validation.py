"""Pinned template validation. Unsupported rules are reported as incomplete."""
import asyncio
import csv
import io
import hashlib
import json
import time
import math
import re
from collections import Counter, OrderedDict
from urllib.parse import unquote, urlsplit
from semantic_version import Version

from .template_catalog import CatalogSnapshot
from .value_rules import matches_special, validate_typed

RESERVED = {'not available': 'allow_not_available', 'not applicable': 'allow_not_applicable',
            'anonymized': 'allow_anonymized', 'pooled': 'allow_pooled'}

# Application file-location contract, also defined by SDRF-Proteomics section 8:
# https://github.com/bigbio/proteomics-sample-metadata/blob/master/sdrf-proteomics/README.adoc
# Older pinned templates omit this column. Do not treat arbitrary unknown columns as validated.
FILE_URI = {'name': 'comment[file uri]', 'requirement': 'optional', 'allow_not_available': True}


def _matches_allowed_value(value: str, params: dict) -> bool:
    allowed = [str(v) for v in params.get('values', [])]
    return value in allowed if params.get('case_sensitive', False) else value.lower() in [v.lower() for v in allowed]


def validate_value(definition: dict, value: str) -> tuple[list[dict], set[str]]:
    issues, deferred = [], set()
    def report(message, level='error'):
        issues.append(dict(message=message, column=definition['name'], row=-1, value=value, level=level, suggestion=None))
    if not value.strip():
        report('Empty cell.'); return issues, deferred
    if value.lower() in RESERVED:
        permission = definition.get(RESERVED[value.lower()])
        if permission is True: return issues, deferred
        enumerated = any(rule['validator_name'] == 'values' and _matches_allowed_value(value, rule.get('params', {}))
                         for rule in definition.get('validators', []))
        special = any(matches_special(value, rule.get('params', {})) for rule in definition.get('validators', []))
        if permission is False or not (enumerated or special):
            report('Reserved value is not allowed.'); return issues, deferred
    kind = definition.get('type')
    if definition['name'] == 'comment[data file]' and ('/' in value or '\\' in value):
        report('Data file must contain only the file name; put the full download URL in comment[file uri].')
    if definition['name'] == 'comment[file uri]':
        try:
            uri = urlsplit(value)
            valid_uri = uri.scheme.lower() in ('http', 'https', 'ftp', 'ftps') and bool(uri.hostname) and bool(uri.path.rsplit('/', 1)[-1]) and not any(c.isspace() for c in value)
        except ValueError: valid_uri = False
        if not valid_uri: report('File URI must be a complete download URL including the file name.')
    if kind == 'integer' and not re.fullmatch(r'[+-]?\d+', value): report('Expected an integer.')
    if kind == 'float':
        try: valid = math.isfinite(float(value))
        except ValueError: valid = False
        if not valid: report('Expected a finite number.')
    for rule in definition.get('validators', []):
        validator, params = rule['validator_name'], rule.get('params', {})
        level = rule.get('error_level', params.get('error_level', 'error'))
        valid = True
        if validator == 'single_cardinality_validator': continue
        if validator == 'values': valid = _matches_allowed_value(value, params)
        elif validator == 'pattern':
            valid = re.search(params['pattern'], value, 0 if params.get('case_sensitive', True) else re.I) is not None
        elif validator == 'semver':
            prefix = params.get('prefix', '')
            try:
                parsed = Version(value[len(prefix):]) if value.startswith(prefix) else None
                valid = parsed is not None and (params.get('allow_prerelease', True) or not parsed.prerelease)
            except ValueError: valid = False
        else:
            valid = validate_typed(validator, value, params)
            if valid is None:
                deferred.add(validator)
                continue
        if not valid: report(params.get('description') or f'Value fails {validator}.', level)
    return issues, deferred


def validate_table(snapshot: CatalogSnapshot, selected: list[dict], tsv: str) -> dict:
    resolved = snapshot.resolve(selected, availability=False)
    issues, deferred = [], set()
    has_errors = False
    def report(message, column=None, row=-1, value=None, level='error'):
        nonlocal has_errors
        has_errors = has_errors or level == 'error'
        if len(issues) < 500:
            issues.append(dict(message=message, column=column, row=row, value=value, level=level, suggestion=None))
    for message in resolved['errors']: report(message)
    rows = list(csv.reader(io.StringIO(tsv), delimiter='\t'))
    if len(rows) < 2:
        report('An SDRF header and at least one data row are required.')
        return {'snapshotId': snapshot.snapshot_id, 'issues': issues, 'complete': False, 'valid': False, 'pendingRules': []}
    headers, data = rows[0], rows[1:]
    counts = Counter(headers)
    definitions = {c['name']: c for c in resolved['columns']}
    definitions.setdefault(FILE_URI['name'], FILE_URI)
    for definition in definitions.values():
        name = definition['name']
        if definition.get('requirement') == 'required' and not counts[name]: report('Required column is missing.', name)
        single = definition.get('cardinality') == 'single' or any(v['validator_name'] == 'single_cardinality_validator' for v in definition.get('validators', []))
        if single and counts[name] > 1: report('This column must occur only once.', name)
    for index, row in enumerate(data):
        if len(row) != len(headers):
            report('Row length does not match the header.', row=index); continue
        for name, value in zip(headers, row):
            definition = definitions.get(name)
            if definition is None:
                # Factor values are user-defined. Other extensions have no value rules here.
                if not name.startswith('factor value['): deferred.add(f'unknown column: {name}')
                continue
            errors, pending = validate_value(definition, value)
            deferred.update(pending)
            for issue in errors: report(issue['message'], name, index, value, issue['level'])
        if 'comment[file uri]' in headers and 'comment[data file]' in headers:
            uri_value, file_name = row[headers.index('comment[file uri]')], row[headers.index('comment[data file]')]
            if uri_value.lower() not in RESERVED:
                try: matches = unquote(urlsplit(uri_value).path.rsplit('/', 1)[-1]) == file_name
                except ValueError: matches = False
                if not matches: report('The file name at the end of the URI must match comment[data file].', 'comment[file uri]', index, uri_value)
    for rule in resolved.get('validators', []):
        validator, params = rule['validator_name'], rule.get('params', {})
        if validator == 'min_columns':
            if len(headers) < params.get('min_columns', 0): report('Too few columns for the template.')
        elif validator == 'empty_cells':
            for index, row in enumerate(data):
                for name, value in zip(headers, row):
                    if not value.strip() and name not in definitions: report('Empty cell.', name, index, value)
        elif validator == 'trailing_whitespace_validator':
            for index, row in enumerate(data):
                for name, value in zip(headers, row):
                    if value != value.strip(): report('Leading or trailing whitespace.', name, index, value)
        elif validator == 'combination_of_columns_no_duplicate_validator':
            for field, level in [('column_name','error'), ('column_name_warning','warning')]:
                names = params.get(field, [])
                if not names or any(name not in headers for name in names): continue
                positions = [headers.index(name) for name in names]
                seen = set()
                for index, row in enumerate(data):
                    if len(row) != len(headers): continue
                    key = tuple(row[p].lower() for p in positions)
                    if key in seen: report('Duplicate combination: ' + ', '.join(names), row=index, level=level)
                    seen.add(key)
        elif validator == 'column_name_validator':
            for name in headers:
                if name != name.strip().lower() or not (name in ('source name', 'assay name', 'technology type') or re.fullmatch(r'(?:characteristics|comment|factor value)\[[^\[\]]+\]', name)):
                    report('Invalid SDRF column name. Use lowercase standard headers.', name)
        elif validator == 'column_order' and not params:
            if headers[0] != 'source name': report('The first column must be source name.', headers[0])
            priorities = [0 if name=='source name' else 1 if name.startswith('characteristics[') else 2 if name=='assay name' else 3 if name=='technology type' else 5 if name.startswith('factor value[') else 4 for name in headers]
            if priorities != sorted(priorities): report('Columns must follow sample metadata, assay/technology, data metadata, then factors.')
        else: deferred.add(validator)
    if deferred:
        report('Additional validation is required for: ' + ', '.join(sorted(deferred)) + '. This snapshot preflight does not claim a complete SDRF/ontology validation.', level='warning')
    if has_errors and not any(i['level'] == 'error' for i in issues):
        issues.append(dict(message='Additional validation errors were omitted from the issue preview.', column=None, row=-1, value=None, level='error', suggestion=None))
    return {'snapshotId': snapshot.snapshot_id, 'issues': issues, 'complete': not deferred, 'pendingRules': sorted(deferred),
            'valid': not has_errors}


# Retain bounded, expiring progress across retries, including tables larger than the term cache.
_table_checks: OrderedDict[str, tuple[float, dict]] = OrderedDict()
ONTOLOGY_BATCH_SIZE = 500
ONTOLOGY_REQUEST_TIMEOUT = 45


async def validate_table_complete(snapshot: CatalogSnapshot, selected: list[dict], tsv: str) -> dict:
    from .attribute_rules import ontology_rules, check_ontology_value
    result = validate_table(snapshot, selected, tsv)
    rows = list(csv.reader(io.StringIO(tsv), delimiter='\t'))
    if len(rows) < 2: return result
    definitions = {c['name']: c for c in snapshot.resolve(selected, availability=False)['columns']}
    jobs = {}
    for row_index, row in enumerate(rows[1:]):
        if len(row) != len(rows[0]): continue
        for name, value in zip(rows[0], row):
            definition = definitions.get(name)
            if not definition or not ontology_rules(definition) or not value.strip() or value.lower() in RESERVED: continue
            jobs.setdefault((name, value), []).append(row_index)
    pending = set(result['pendingRules']) - {'ontology'}
    issues = [issue for issue in result['issues'] if not issue['message'].startswith('Additional validation is required for:')]
    identity = hashlib.sha256(json.dumps([snapshot.snapshot_id, selected, definitions, tsv], sort_keys=True).encode()).hexdigest()
    now = time.monotonic()
    for key in list(_table_checks):
        if _table_checks[key][0] <= now: del _table_checks[key]
    if identity not in _table_checks: _table_checks[identity] = (now + 3600, {})
    _table_checks.move_to_end(identity)
    while len(_table_checks) > 8: _table_checks.popitem(last=False)
    checks = _table_checks[identity][1]
    semaphore = asyncio.Semaphore(6)
    async def check(key):
        async with semaphore:
            return key, await check_ontology_value(definitions[key[0]], key[1])
    # Completed checks do not consume the next batch, so every retry advances.
    keys = [key for key in jobs if key not in checks]
    tasks = [asyncio.create_task(check(key)) for key in keys[:ONTOLOGY_BATCH_SIZE]]
    done, unfinished = await asyncio.wait(tasks, timeout=ONTOLOGY_REQUEST_TIMEOUT) if tasks else (set(), set())
    for task in unfinished: task.cancel()
    if unfinished: await asyncio.gather(*unfinished, return_exceptions=True)
    current = dict(checks)
    for task in tasks:
        if task not in done: continue
        key, checked = task.result()
        current[key] = checked
        if checked['status'] != 'incomplete': checks[key] = checked
    current.update(checks)
    remaining = len(jobs) - len(checks)
    if remaining: pending.add(f'ontology: {remaining} values remain; retry validation to continue')
    for (name, value), checked in current.items():
        for issue in checked.get('issues', []):
            issues.append(dict(issue, column=name, value=value, row=jobs[(name,value)][0], rows=jobs[(name,value)], suggestion=None))
    if pending:
        issues.append(dict(column=None,row=-1,value=None,level='warning',suggestion=None,
                           message='Validation incomplete. Unchecked rules: ' + ', '.join(sorted(pending))))
    result.update(issues=issues, complete=not pending, pendingRules=sorted(pending),
                  valid=result['valid'] and not any(issue['level']=='error' for issue in issues),
                  checkedOntologyValues=len(checks), remainingOntologyValues=remaining)
    return result
