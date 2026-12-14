"""Template-scoped ontology search and verification shared by UI, agent and validation."""
from __future__ import annotations

import asyncio
import json
import re
import time
from collections import OrderedDict
from contextvars import ContextVar
from urllib.parse import quote

from .template_catalog import CatalogError, get_catalog
from .tools import ontology
from .tools.http import ToolHttpError

active_rules: ContextVar[dict | None] = ContextVar('attribute_rules', default=None)
_cache: OrderedDict[str, tuple[float, dict]] = OrderedDict()


async def resolve_rules(snapshot_id: str, selected: list[dict]) -> dict:
    snapshot = await get_catalog().get(snapshot_id)
    resolved = snapshot.resolve(selected, availability=False)
    if resolved['errors']:
        raise CatalogError('; '.join(resolved['errors']))
    return {column['name']: column for column in resolved['columns']}


def column_rule(rules: dict, name: str) -> dict:
    if name.strip().lower() in rules:
        return rules[name.strip().lower()]
    key = ontology.column_key(name)
    matches = [rule for full, rule in rules.items() if ontology.column_key(full) == key]
    if len(matches) != 1:
        raise ToolHttpError(f'No unambiguous attribute named {name} in the selected templates.')
    return matches[0]


def ontology_rules(column: dict) -> list[dict]:
    return [rule.get('params', {}) for rule in column.get('validators', []) if rule['validator_name'] == 'ontology']


def allowed_ontologies(column: dict) -> list[str]:
    groups = [set(str(x).lower() for x in rule.get('ontologies', [])) for rule in ontology_rules(column)]
    return sorted(set.intersection(*groups)) if groups else []


def _id(doc: dict) -> str:
    return str(doc.get('obo_id') or doc.get('short_form', '').replace('_', ':')).lower()


async def _in_branch(doc: dict, ontologies: list[str], parent: str) -> bool:
    # A parent identifies a category, not a concrete value for that category.
    if _id(doc) == parent.lower():
        return False
    iri = doc.get('iri')
    if not iri:
        raise ToolHttpError('OLS did not provide an IRI; parent membership could not be checked.')
    prefix = str(doc.get('ontology_name') or doc.get('ontology_prefix') or '').lower()
    if prefix not in ontologies:
        return False
    url = f"{ontology.OLS_TERMS.format(ontology=prefix)}/{quote(quote(iri, safe=''), safe='')}/hierarchicalAncestors"
    data = await ontology.get_json(url, params={'size': 1000}, timeout=12)
    terms = data.get('_embedded', {}).get('terms', [])
    if any(_id(term) == parent.lower() for term in terms):
        return True
    if data.get('page', {}).get('totalPages', 1) > 1:
        raise ToolHttpError('OLS ancestor results were incomplete; retry validation.')
    return False


async def _allowed(doc: dict, column: dict) -> bool:
    if doc.get('is_obsolete'):
        return False
    for rule in ontology_rules(column):
        allowed = [str(x).lower() for x in rule.get('ontologies', [])]
        if str(doc.get('ontology_name') or doc.get('ontology_prefix') or '').lower() not in allowed:
            return False
        parent = rule.get('parent_accession') or rule.get('parent_term')
        if parent and not await _in_branch(doc, allowed, parent):
            return False
    return True


async def search(column: dict, query: str, limit: int = 8) -> dict:
    targets = allowed_ontologies(column)
    if not targets:
        raise ToolHttpError('This attribute has no ontology rule. Use its enum or text/format rule.')
    data = await ontology.get_json(ontology.OLS_SELECT, params={
        'q': query.strip(), 'ontology': ','.join(targets), 'rows': min(40, max(8, limit * 3)),
        'fieldList': 'iri,label,short_form,obo_id,ontology_name,ontology_prefix,description,is_obsolete,synonym',
    }, timeout=12)
    docs = data.get('response', {}).get('docs', [])
    semaphore = asyncio.Semaphore(6)
    async def candidate(doc):
        async with semaphore:
            return ontology._format_term(doc) if await _allowed(doc, column) else None
    try:
        matches = await asyncio.wait_for(asyncio.gather(*(candidate(doc) for doc in docs)), timeout=25)
    except TimeoutError as error:
        raise ToolHttpError('Template ontology search timed out. Try a more specific query.') from error
    terms = [term for term in matches if term][:limit]
    return {'ok': bool(terms), 'column': column['name'], 'query': query, 'terms': terms,
            'ontologiesSearched': targets, 'ruleSource': column.get('provenance', []),
            'error': None if terms else 'No term matches this attribute and its template constraints.'}


def term_parts(value: str) -> tuple[str, str | None]:
    if '=' in value:
        pairs = [part.strip().split('=', 1) for part in value.split(';')]
        if any(len(pair) != 2 for pair in pairs):
            raise ValueError('Use one ontology term; unstructured multi-value combinations are not supported by this rule.')
        keys = [key.upper() for key, _ in pairs]
        if len(keys) != len(set(keys)):
            raise ValueError('Repeated term keys are ambiguous. Use the template-supported representation.')
        fields = {key.upper(): val.strip() for key, val in pairs}
        label, accession = fields.get('NT', ''), fields.get('AC')
        if not label and not accession:
            raise ValueError('Supply an ontology label or accession.')
        return label, accession
    if ';' in value or '|' in value:
        raise ValueError('Multiple ontology values require an explicitly supported template format; verify each file’s method.')
    if re.fullmatch(r'[A-Za-z][A-Za-z0-9_]*:\d+', value):
        return '', value
    return value, None


async def verify(column: dict, value: str) -> dict:
    key = json.dumps([column, value], sort_keys=True)
    cached = _cache.get(key)
    if cached and cached[0] > time.monotonic():
        _cache.move_to_end(key)
        return dict(cached[1])
    try:
        label, accession = term_parts(value.strip())
    except ValueError as error:
        return {'status': 'invalid', 'message': str(error)}
    targets = allowed_ontologies(column)
    if not targets:
        return {'status': 'incomplete', 'message': 'No ontology rule is available for this attribute.'}
    try:
        params = {'q': accession or label, 'ontology': ','.join(targets), 'rows': 20,
                  'fieldList': 'iri,label,short_form,obo_id,ontology_name,ontology_prefix,description,is_obsolete,synonym'}
        if accession:
            params['queryFields'] = 'obo_id,short_form'
        data = await ontology.get_json(ontology.OLS_SELECT, params=params, timeout=12)
        for doc in data.get('response', {}).get('docs', []):
            if accession and _id(doc) != accession.lower():
                continue
            synonyms = doc.get('synonym') or []
            if isinstance(synonyms, str): synonyms = [synonyms]
            labels = {str(x).strip().lower() for x in [doc.get('label', ''), *synonyms]}
            if label and label.strip().lower() not in labels:
                continue
            if await _allowed(doc, column):
                result = {'status': 'valid', 'term': ontology._format_term(doc)}
                break
        else:
            result = {'status': 'invalid', 'message': 'No matching non-obsolete term with this name/accession satisfies the attribute’s ontology and parent constraints.'}
    except (ToolHttpError, TimeoutError) as error:
        return {'status': 'incomplete', 'message': f'Ontology verification unavailable: {error}'}
    _cache[key] = (time.monotonic() + 3600, result)
    while len(_cache) > 2048:
        _cache.popitem(last=False)
    return dict(result)


def serialized_value(value) -> str:
    if isinstance(value, str): return value
    if isinstance(value, dict):
        label = value.get('label') or value.get('name') or ''
        accession = value.get('id') or value.get('msAccession') or value.get('unimodAccession')
        parts = [f'NT={label}'] if label else []
        if accession: parts.append(f'AC={accession}')
        if 'targetAminoAcids' in value:
            parts.extend([f"MT={value.get('type', '')}", f"TA={value['targetAminoAcids']}"])
            if value.get('position'): parts.append(f"PP={value['position']}")
        return ';'.join(parts)
    raise ValueError('Unsupported attribute value.')


async def check_ontology_value(column: dict, value: str) -> dict:
    """Apply each ontology rule's own severity, shared by fields and tables."""
    issues, term, incomplete = [], None, False
    for rule in column.get('validators', []):
        if rule['validator_name'] != 'ontology': continue
        scoped = {**column, 'validators': [rule]}
        try: checked = await asyncio.wait_for(verify(scoped, value), timeout=20)
        except TimeoutError: checked = {'status': 'incomplete', 'message': 'Ontology verification timed out. Retry validation.'}
        if checked['status'] == 'valid':
            term = checked.get('term', term)
            continue
        incomplete = incomplete or checked['status'] == 'incomplete'
        level = 'warning' if checked['status'] == 'incomplete' else rule.get('error_level', rule.get('params', {}).get('error_level', 'error'))
        issues.append({'level': level, 'message': checked['message']})
    status = 'incomplete' if incomplete else 'invalid' if any(i['level'] == 'error' for i in issues) else 'valid'
    result = {'status': status, 'issues': issues, 'warnings': [i['message'] for i in issues if i['level'] == 'warning']}
    if issues: result['message'] = '; '.join(i['message'] for i in issues)
    elif term: result['term'] = term
    return result


async def check_value(column: dict, value: str) -> dict:
    from .template_validation import validate_value
    issues, deferred = validate_value(column, value)
    errors = [i for i in issues if i['level'] == 'error']
    warnings = [i['message'] for i in issues if i['level'] == 'warning']
    if errors:
        return {'status': 'invalid', 'issues': issues, 'warnings': warnings, 'message': '; '.join(i['message'] for i in errors)}
    if deferred - {'ontology'}:
        return {'status': 'incomplete', 'issues': issues, 'warnings': warnings, 'message': 'Validation not implemented for: ' + ', '.join(sorted(deferred - {'ontology'}))}
    if 'ontology' in deferred and value.lower() not in {'not available', 'not applicable', 'anonymized', 'pooled'}:
        result = await check_ontology_value(column, value)
        return {**result, 'issues': issues + result['issues'], 'warnings': warnings + result['warnings']}
    return {'status': 'valid', 'issues': issues, 'warnings': warnings}


async def gate_actions(actions: list, rules: dict) -> tuple[list, list[str]]:
    """Check each field under its own authoritative rule, including protocol actions."""
    kept, rejected = [], []
    legacy = {'setInstrument': 'comment[instrument]', 'setCleavageAgent': 'comment[cleavage agent details]',
              'setModifications': 'comment[modification parameters]', 'setPrecursorMassTolerance': 'comment[precursor mass tolerance]',
              'setFragmentMassTolerance': 'comment[fragment mass tolerance]'}
    for action in actions:
        pairs = []
        if action.op in ('setProtocolValue', 'setTemplateValue', 'addCharacteristicChoice'):
            name, value = action.args[:2]
            if action.op == 'addCharacteristicChoice' and len(action.args) > 2 and action.args[2]:
                term = action.args[2]
                value = {'label': value, 'id': term.get('id')}
            pairs = [(name, value)]
        elif action.op == 'setSampleCharacteristicValue': pairs = [(action.args[1], action.args[2])]
        elif action.op in legacy: pairs = [(legacy[action.op], action.args[0])]
        elif action.op == 'applyCharacteristicDraft':
            pairs = [(action.args[0], {'label': c['value'], 'id': (c.get('ontologyTerm') or {}).get('id')} if c.get('ontologyTerm') else c['value']) for c in action.args[1]]
        errors = []
        for name, value in pairs:
            column = rules.get(name)
            if column is None:
                errors.append(f'{name}: no rule in the selected templates.'); continue
            if value in ('', []) and column.get('requirement') != 'required': continue
            if value == []:
                errors.append(f'{name}: a required value cannot be empty.'); continue
            for entry in value if isinstance(value, list) else [value]:
                try: result = await check_value(column, serialized_value(entry))
                except ValueError as error: result = {'status':'invalid', 'message':str(error)}
                if result['status'] != 'valid': errors.append(f"{name}: {result['status']}: {result.get('message', 'Correct the value.')}")
        if errors: rejected.extend(errors)
        else: kept.append(action)
    return kept, rejected
