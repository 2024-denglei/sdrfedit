"""Local value validators for the versioned YAML template vocabulary."""
from datetime import date
import math
import re

NUMBER = r'[+-]?(?:\d+(?:\.\d*)?|\.\d+)'
ACCESSIONS = {'biosample': r'(?:SAMN|SAMEA|SAMD)\d+', 'cellosaurus': r'CVCL_[A-Z0-9]+',
              'proteomexchange': r'PXD\d+'}


def matches_special(value: str, params: dict) -> bool:
    return value in [str(v) for v in params.get('special_values', [])]


def validate_typed(validator: str, value: str, params: dict) -> bool | None:
    """None means the rule/format is unsupported, never successful by default."""
    if validator in ('number_with_unit', 'identifier', 'accession', 'date', 'mz_value', 'mz_range_interval') and matches_special(value, params):
        return True
    if validator == 'number_with_unit':
        match = re.fullmatch(rf'({NUMBER})\s*([^\s]+)', value)
        if not match or match[2] not in params.get('units', []): return False
        number = float(match[1])
        return (math.isfinite(number) and (params.get('allow_negative', False) or number >= 0)
                and (params.get('allow_decimal', True) or number.is_integer())
                and params.get('min', -math.inf) <= number <= params.get('max', math.inf))
    if validator == 'accession':
        if params.get('format'):
            pattern = ACCESSIONS.get(params['format'])
            if pattern is None: return None
        else:
            prefix, suffix = params.get('prefix', ''), params.get('suffix', r'\d+')
            pattern = f"(?:{prefix})(?:{suffix})"
        return re.fullmatch(pattern, value) is not None
    if validator == 'identifier':
        pattern = params.get('pattern') or f"(?:{params.get('prefix', '')})(?:{params.get('charset', '[A-Za-z0-9_-]')})+(?:{params.get('suffix', '')})"
        return re.fullmatch(pattern, value) is not None
    if validator == 'date':
        if params.get('format', 'iso8601') != 'iso8601': return None
        match = re.fullmatch(r'(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?', value)
        if not match: return False
        precision = 'day' if match[3] else 'month' if match[2] else 'year'
        if precision not in params.get('precision', ['year', 'month', 'day']): return False
        try: date(int(match[1]), int(match[2] or 1), int(match[3] or 1))
        except ValueError: return False
        return True
    if validator == 'structured_kv':
        separator, definitions = params.get('separator', ';'), params.get('fields')
        if not separator or not isinstance(definitions, list): return None
        fields = {}
        for part in value.split(separator):
            key, equal, content = part.strip().partition('=')
            if not equal or not key or key in fields: return False
            fields[key] = content
        for definition in definitions:
            key, pattern = definition.get('key'), definition.get('value')
            if not key or not isinstance(pattern, str): return None
            if key not in fields or re.fullmatch(pattern, fields[key]) is None: return False
        return True
    if validator in ('mz_value', 'mz_range_interval'):
        unit_value = rf'({NUMBER})\s*m/z'
        pattern = unit_value if validator == 'mz_value' else rf'{unit_value}\s*-\s*{unit_value}'
        match = re.fullmatch(pattern, value)
        if not match: return False
        numbers = [float(n) for n in match.groups()]
        return (all(math.isfinite(n) and n > 0 and params.get('min', -math.inf) <= n <= params.get('max', math.inf) for n in numbers)
                and (len(numbers) == 1 or numbers[0] <= numbers[1]))
    return None
