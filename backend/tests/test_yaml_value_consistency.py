"""Regression cases for YAML formats, severity, and resumable ontology validation."""
import pytest
from app import attribute_rules as rules, template_validation as tables
from app.llm.action_args import normalize_action_args
from app.schemas import WizardAction
from test_template_catalog import snapshot, doc


@pytest.fixture(autouse=True)
def clear_progress():
    rules._cache.clear()
    tables._table_checks.clear()
    yield
    rules._cache.clear()
    tables._table_checks.clear()


def column(kind, params=None, level='error', **extra):
    return {'name': 'comment[test]', 'validators': [{'validator_name': kind, 'params': params or {}, 'error_level': level}], **extra}


@pytest.mark.parametrize('kind,params,value,valid', [
    ('number_with_unit', {'units':['°C'],'allow_negative':True,'special_values':['room temperature']}, 'room temperature', True),
    ('number_with_unit', {'units':['°C'],'allow_negative':True}, '-20 °C', True),
    ('number_with_unit', {'units':['ppm']}, '0 ppm', True),
    ('number_with_unit', {'units':['ppm']}, '-1 ppm', False),
    ('number_with_unit', {'units':['ppm'],'allow_decimal':False}, '1.5 ppm', False),
    ('number_with_unit', {'units':['%'],'min':0,'max':100}, '101 %', False),
    ('number_with_unit', {'units':['ppm']}, '10 Da', False),
    ('number_with_unit', {'units':['ppm']}, '10', False),
    ('date', {'format':'iso8601','precision':['year','month','day']}, '2024', True),
    ('date', {'precision':['month']}, '2024-02', True),
    ('date', {'precision':['day']}, '2024-02-29', True),
    ('date', {'precision':['day']}, '2023-02-29', False),
    ('date', {'precision':['day']}, '2024-13-01', False),
    ('date', {'precision':['day']}, '2024-02', False),
    ('date', {}, '0000', False),
    ('accession', {'format':'cellosaurus'}, 'CVCL_0030', True),
    ('accession', {'format':'cellosaurus'}, 'CVCL:0030', False),
    ('accession', {'format':'proteomexchange'}, 'PXD000001', True),
    ('accession', {'prefix':'[A-Z]+','suffix':r'\d+'}, 'MGYA00001234', True),
    ('accession', {'format':'biosample'}, 'SAMEA1234', True),
    ('identifier', {}, 'patient-001', True),
    ('identifier', {}, 'patient 001', False),
    ('identifier', {'charset':'[A-Za-z0-9_.-]'}, 'patient.001', True),
    ('identifier', {'special_values':['anonymized']}, 'anonymized', True),
    ('mz_value', {}, '200m/z', True),
    ('mz_value', {}, '0m/z', False),
    ('mz_value', {}, 'NaNm/z', False),
    ('mz_range_interval', {}, '100m/z-1500m/z', True),
    ('mz_range_interval', {}, '1500m/z-100m/z', False),
    ('mz_range_interval', {}, '100-1500', False),
])
async def test_typed_rules_match_between_field_and_table(kind, params, value, valid):
    definition = column(kind, params)
    checked = await rules.check_value(definition, value)
    catalog = snapshot({**doc('tech','technology'),'columns':[definition]})
    report = await tables.validate_table_complete(catalog,[{'name':'tech'}],f'comment[test]\n{value}\n')
    assert checked['status'] == ('valid' if valid else 'invalid')
    assert report['valid'] == valid and report['complete']


@pytest.mark.parametrize('value,valid', [
    ('NT=DSS;AC=XLMOD:02001',True),
    ('NT=DSSO;AC=XLMOD:02010;CL=yes;TA=K,S,T,Y,nterm',True),
    ('NT=DSS',False), ('NT=;AC=XLMOD:02001',False),
    ('NT=DSS;AC=MS:1001',False), ('NT=DSS;AC=XLMOD:02001;AC=XLMOD:02002',False),
])
async def test_structured_kv_checks_required_keys_and_patterns(value,valid):
    definition=column('structured_kv',{'separator':';','fields':[{'key':'NT','value':'.+'},{'key':'AC','value':r'(XLMOD|CHEBI|UNIMOD):\d+'}]})
    assert (await rules.check_value(definition,value))['status'] == ('valid' if valid else 'invalid')


async def test_unknown_formats_still_fail_closed():
    assert (await rules.check_value(column('date',{'format':'future'}),'2024'))['status']=='incomplete'
    assert (await rules.check_value(column('accession',{'format':'future'}),'ABC123'))['status']=='incomplete'


async def test_reserved_flags_override_special_values():
    assert (await rules.check_value(column('identifier',{'special_values':['pooled']},allow_pooled=False),'pooled'))['status']=='invalid'
    assert (await rules.check_value(column('number_with_unit',{'units':['ppm']},allow_not_applicable=True),'not applicable'))['status']=='valid'


@pytest.mark.parametrize('kind,value', [('date','not a date'),('pattern','mismatch'),('ontology','unknown instrument')])
@pytest.mark.parametrize('level', ['warning','error'])
async def test_warning_severity_is_identical_for_fields_actions_and_tables(monkeypatch,kind,value,level):
    params={'date':{'precision':['day']},'pattern':{'pattern':'^expected$'},'ontology':{'ontologies':['ms']}}[kind]
    definition=column(kind,params,level)
    async def missing(*a,**k): return {'response':{'docs':[]}}
    monkeypatch.setattr(rules.ontology,'get_json',missing)
    checked=await rules.check_value(definition,value)
    assert checked['status']==('valid' if level=='warning' else 'invalid')
    assert bool(checked['warnings'])==(level=='warning')
    action=WizardAction(step='protocol',op='setProtocolValue',args=['comment[test]',value,'all'])
    kept,rejected=await rules.gate_actions([action],{'comment[test]':definition})
    assert bool(kept)==(level=='warning')
    catalog=snapshot({**doc('tech','technology'),'columns':[definition]})
    report=await tables.validate_table_complete(catalog,[{'name':'tech'}],f'comment[test]\n{value}\n')
    assert report['complete'] and report['valid']==(level=='warning')


async def test_ontology_network_failure_is_incomplete_even_for_warning_rules(monkeypatch):
    from app.tools.http import ToolHttpError
    async def offline(*a,**k):raise ToolHttpError('offline')
    monkeypatch.setattr(rules.ontology,'get_json',offline)
    assert (await rules.check_value(column('ontology',{'ontologies':['ms']},'warning'),'unknown'))['status']=='incomplete'


async def test_pride_instrument_is_accepted_only_when_yaml_allows_it(monkeypatch):
    term={'obo_id':'PRIDE:0000123','label':'Instrument','ontology_name':'pride','iri':'https://example.org/pride'}
    async def lookup(*a,**k):return {'response':{'docs':[term]}}
    monkeypatch.setattr(rules.ontology,'get_json',lookup)
    name='comment[instrument]'
    definition={**column('ontology',{'ontologies':['ms','pride']}),'name':name}
    value={'id':term['obo_id'],'label':term['label']}
    args=normalize_action_args('setProtocolValue',[name,value,'all'])
    action=WizardAction(step='protocol',op='setProtocolValue',args=args)
    kept,rejected=await rules.gate_actions([action],{name:definition})
    assert kept and not rejected
    definition['validators'][0]['params']['ontologies']=['ms']
    kept,rejected=await rules.gate_actions([action],{name:definition})
    assert not kept and rejected


async def test_each_ontology_rule_uses_its_own_severity(monkeypatch):
    definition=column('ontology',{'ontologies':['ms']},'error')
    definition['validators'].append({'validator_name':'ontology','params':{'ontologies':['ms'],'parent_term':'MS:parent'},'error_level':'warning'})
    async def verify(col,value):
        return {'status':'invalid','message':'Wrong branch'} if col['validators'][0]['params'].get('parent_term') else {'status':'valid'}
    monkeypatch.setattr(rules,'verify',verify)
    result=await rules.check_value(definition,'term')
    assert result['status']=='valid' and result['warnings']==['Wrong branch']


async def test_large_tables_resume_after_500_without_losing_earlier_errors(monkeypatch):
    definition=column('ontology',{'ontologies':['ms']})
    catalog=snapshot({**doc('tech','technology'),'columns':[definition]})
    calls=[]
    async def verify(col,value):
        calls.append(value)
        return {'status':'invalid','message':'Invalid term'} if value=='term0' else {'status':'valid'}
    monkeypatch.setattr(rules,'verify',verify)
    tsv='comment[test]\n'+'\n'.join(f'term{i}' for i in range(1201))+'\n'
    for expected in (500,1000,1201):
        report=await tables.validate_table_complete(catalog,[{'name':'tech'}],tsv)
        assert report['checkedOntologyValues']==expected
        assert report['remainingOntologyValues']==1201-expected
        assert report['complete']==(expected==1201)
        assert not report['valid']
        assert any(issue.get('value')=='term0' for issue in report['issues'])
    assert len(calls)==1201 and len(set(calls))==1201
    # Changed constraints cannot reuse the previous table approval.
    definition['validators'][0]['params']['ontologies']=['pride']
    other=snapshot({**doc('tech','technology'),'columns':[definition]})
    report=await tables.validate_table_complete(other,[{'name':'tech'}],tsv)
    assert report['checkedOntologyValues']==500 and len(calls)==1701


async def test_error_after_issue_preview_limit_still_blocks_completion():
    warning = {'name':'comment[warning]', 'validators':[{'validator_name':'pattern','params':{'pattern':'^ok$'},'error_level':'warning'}]}
    error = {'name':'comment[error]', 'validators':[{'validator_name':'pattern','params':{'pattern':'^ok$'}}]}
    catalog=snapshot({**doc('tech','technology'),'columns':[warning,error]})
    tsv='comment[warning]\tcomment[error]\n' + 'bad\tok\n'*500 + 'bad\tbad\n'
    report=await tables.validate_table_complete(catalog,[{'name':'tech'}],tsv)
    assert report['complete'] and not report['valid']
    assert any(issue['level']=='error' for issue in report['issues'])
