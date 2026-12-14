"""Compare a saved editor batch to a local reference collection. No network or model calls."""

import argparse
import csv
import json
import re
from collections import Counter
from math import comb
from pathlib import Path
from urllib.parse import unquote, urlsplit


def filename(value):
    if re.match(r'^(?:https?|ftps?)://', value, flags=re.I):
        return unquote(urlsplit(value).path.rsplit('/', 1)[-1])
    return value.replace('\\', '/').rstrip('/').rsplit('/', 1)[-1]


def term(value):
    # Compare names across plain and NT=...;AC=... formats for label identity.
    match = re.search(r'(?:^|;)NT=([^;]+)', value, re.I)
    return (match.group(1) if match else value).strip().casefold()


def read_table(path):
    with path.open(encoding='utf-8-sig', newline='') as handle:
        rows = csv.reader(handle, delimiter='\t')
        headers = [name.strip().lower() for name in next(rows, [])]
        counts = Counter()
        columns = []
        for name in headers:
            counts[name] += 1
            columns.append(name if counts[name] == 1 else f'{name} #{counts[name]}')
        for key in ('source name', 'comment[data file]'):
            if counts[key] != 1:
                raise ValueError(f'Expected one {key} column')
        result = {}
        for number, row in enumerate(rows, start=2):
            if len(row) != len(columns):
                raise ValueError(f'Row {number} has the wrong width')
            data = dict(zip(columns, (value.strip() for value in row)))
            key = (filename(data['comment[data file]']), term(data.get('comment[label]', '')))
            if not key[0] or not data['source name'] or key in result:
                raise ValueError(f'Missing or ambiguous file/channel identity at row {number}')
            result[key] = data
        if not result:
            raise ValueError('No data rows')
        return result


def ratio(numerator, denominator):
    return round(numerator / denominator, 6) if denominator else None


def pair_count(values):
    return sum(comb(n, 2) for n in Counter(values).values())


def compare(generated, reference):
    """Compare common file/channel assignments without requiring identical sample IDs."""
    common = sorted(generated.keys() & reference.keys())
    generated_ids = [generated[k]['source name'] for k in common]
    reference_ids = [reference[k]['source name'] for k in common]
    predicted = pair_count(generated_ids)
    expected = pair_count(reference_ids)
    matched = pair_count(zip(generated_ids, reference_ids))
    differences = []
    filled = eligible = equal = 0
    for key, ref in sorted(reference.items()):
        actual = generated.get(key, {})
        for column, value in ref.items():
            if not column.startswith(('characteristics[', 'factor value[', 'comment[')):
                continue
            if column.startswith(('comment[data file]', 'comment[file uri]', 'comment[label]', 'comment[sdrf ')):
                continue
            if value.casefold() in ('', 'not available', 'not applicable', 'anonymized'):
                continue
            eligible += 1
            found = actual.get(column, '')
            if found.casefold() not in ('', 'not available', 'not applicable', 'anonymized'):
                filled += 1
                if value.casefold() == found.casefold():
                    equal += 1
                    continue
            differences.append(dict(file=key[0], label=key[1], column=column, reference=value, generated=found))
    return dict(
        generated_sources=len({r['source name'] for r in generated.values()}),
        reference_sources=len({r['source name'] for r in reference.values()}),
        common_keys=len(common), missing_keys=sorted(reference.keys() - generated.keys()),
        extra_keys=sorted(generated.keys() - reference.keys()),
        same_source_pairs=dict(generated=predicted, reference=expected, matched=matched,
                               f1=ratio(2 * matched, predicted + expected)),
        fields=dict(reference=eligible, filled=filled, equal=equal, coverage=ratio(filled, eligible),
                    agreement=ratio(equal, filled)), differences=differences,
    )


def evaluate(batch, references):
    results = []
    with (batch / 'summary.csv').open(encoding='utf-8-sig', newline='') as handle:
        for entry in csv.DictReader(handle):
            accession = entry['accession']
            if not re.fullmatch(r'PXD\d+', accession):
                raise ValueError(f'Invalid project ID: {accession}')
            refs = sorted((references / accession).glob('*.sdrf.tsv'))
            row = dict(accession=accession, status=entry['status'], reference_count=len(refs),
                       duration_seconds=entry.get('duration_seconds') or None)
            results.append(row)
            if entry['status'] != 'success':
                row['skipped'] = 'No successful export'
            elif len(refs) != 1:
                row['skipped'] = 'Expected one reference'
            else:
                try:
                    output = (batch / entry['sdrf_path']).resolve()
                    if not output.is_relative_to(batch.resolve()):
                        raise ValueError('Export outside batch directory')
                    row['comparison'] = compare(read_table(output), read_table(refs[0]))
                except (ValueError, OSError, csv.Error) as error:
                    row['skipped'] = str(error)
    counts = Counter(r['status'] for r in results)
    return dict(interpretation='Structural agreement only. Reference annotations have not been independently verified.',
                projects=len(results), statuses=counts, completion=ratio(counts['success'], len(results)),
                with_reference=sum(bool(r['reference_count']) for r in results),
                compared=sum('comparison' in r for r in results), results=results)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('batch', type=Path)
    parser.add_argument('references', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    if not args.references.is_dir():
        parser.error('Reference dataset directory does not exist')
    report = evaluate(args.batch, args.references)
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / 'comparison.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    with (args.output / 'comparison.csv').open('w', encoding='utf-8-sig', newline='') as handle:
        writer = csv.writer(handle)
        writer.writerow(['accession','status','reference_count','generated_sources','reference_sources','common_file_channels',
                         'missing_file_channels','extra_file_channels','same_source_pair_f1','field_coverage','field_agreement','skipped'])
        for row in report['results']:
            data = row.get('comparison', {})
            writer.writerow([row['accession'],row['status'],row['reference_count'],data.get('generated_sources'),
                             data.get('reference_sources'),data.get('common_keys'),
                             len(data['missing_keys']) if data else None,len(data['extra_keys']) if data else None,
                             data.get('same_source_pairs', {}).get('f1'),data.get('fields', {}).get('coverage'),
                             data.get('fields', {}).get('agreement'),row.get('skipped')])
    print(json.dumps({k:v for k,v in report.items() if k != 'results'}))


if __name__ == '__main__':
    main()
