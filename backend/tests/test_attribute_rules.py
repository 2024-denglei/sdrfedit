"""Pinned attribute constraints and honest validation coverage."""
import asyncio
from copy import deepcopy
import pytest
from app import attribute_rules as rules
from app.template_validation import validate_table_complete
from app.schemas import WizardAction
from app.tools import ontology, registry
from app.tools.http import ToolHttpError
from test_template_catalog import snapshot, doc


def column(name='comment[dissociation method]'):
    return {'name':name,'requirement':'recommended','allow_not_available':True,'validators':[
        {'validator_name':'ontology','params':{'ontologies':['ms'],'parent_term':'MS:1000044','error_level':'warning'}}]}


def term(**extra):
    return {'obo_id':'MS:1000133','label':'collision-induced dissociation','synonym':['CID'],
            'ontology_name':'ms','iri':'http://purl.obolibrary.org/obo/MS_1000133',**extra}


@pytest.fixture(autouse=True)
def reset_cache():
    rules._cache.clear()
    from app.template_validation import _table_checks
    _table_checks.clear()
    token=rules.active_rules.set(None)
    yield
    rules.active_rules.reset(token)
    rules._cache.clear()


def mock_ols(monkeypatch, docs=None, parent='MS:1000044'):
    calls=[]
    async def get(url,**kwargs):
        calls.append((url,kwargs))
        if url.endswith('/hierarchicalAncestors'):
            return {'_embedded':{'terms':[{'obo_id':parent}]},'page':{'totalPages':1}}
        return {'response':{'docs':docs if docs is not None else [term()]}}
    monkeypatch.setattr(ontology,'get_json',get)
    return calls


def test_label_accession_parent_and_cache(monkeypatch):
    calls=mock_ols(monkeypatch)
    c=column()
    async def run():
        checked=await rules.verify(c,'NT=collision-induced dissociation;AC=MS:1000133')
        assert checked['status']=='valid'
        assert checked['term']['id']=='MS:1000133'
        before=len(calls)
        assert await rules.verify(c,'NT=collision-induced dissociation;AC=MS:1000133')==checked
        assert len(calls)==before
        assert (await rules.verify(c,'CID'))['status']=='valid'
    asyncio.run(run())
    assert any(url.endswith('/hierarchicalAncestors') for url,_ in calls)


@pytest.mark.parametrize('value',['CID;ETD','CID|ETD','NT=CID;NT=ETD','NT=ETD;AC=MS:1000133','MS:9999999'])
def test_ambiguous_or_mismatched_terms(monkeypatch,value):
    mock_ols(monkeypatch)
    assert asyncio.run(rules.verify(column(),value))['status']=='invalid'


@pytest.mark.parametrize('candidate,parent',[(term(ontology_name='pride'),'MS:1000044'),
    (term(is_obsolete=True),'MS:1000044'),(term(),'MS:1000031'),
    (term(obo_id='MS:1000044',label='dissociation method'),'MS:1000044')])
def test_wrong_ontology_branch_obsolete_and_category(monkeypatch,candidate,parent):
    mock_ols(monkeypatch,[candidate],parent)
    assert asyncio.run(rules.verify(column(),candidate['label']))['status']=='invalid'


def test_network_failure_is_incomplete_and_not_cached(monkeypatch):
    async def fail(*a,**k): raise ToolHttpError('offline')
    monkeypatch.setattr(ontology,'get_json',fail)
    assert asyncio.run(rules.verify(column(),'CID'))['status']=='incomplete'
    mock_ols(monkeypatch)
    assert asyncio.run(rules.verify(column(),'CID'))['status']=='valid'


def test_search_override_cannot_escape_template(monkeypatch):
    calls=mock_ols(monkeypatch)
    async def run():
        token=rules.active_rules.set({'comment[dissociation method]':column()})
        try:
            result=await registry._search_ontology({'column':'dissociation method','query':'CID','ontologies':['pride']},'test')
            assert result['ok'] and result['ontologiesSearched']==['ms']
            with pytest.raises(ToolHttpError): await registry._search_ontology({'column':'instrument','query':'CID'},'test')
        finally: rules.active_rules.reset(token)
    asyncio.run(run())
    assert calls[0][1]['params']['ontology']=='ms'


def test_protocol_and_sample_proposals_share_rules(monkeypatch):
    mock_ols(monkeypatch)
    definitions={'comment[dissociation method]':column(),'characteristics[test]':column('characteristics[test]')}
    for definition in definitions.values(): definition['validators'][0]['params']['error_level'] = 'error'
    actions=[WizardAction(step='protocol',op='setProtocolValue',args=['comment[dissociation method]','CID;ETD','all']),
             WizardAction(step='protocol',op='setProtocolValue',args=['comment[dissociation method]','NT=collision-induced dissociation;AC=MS:1000133','all']),
             WizardAction(step='samples',op='addCharacteristicChoice',args=['characteristics[test]','wrong label',{'id':'MS:1000133','label':'wrong label'}])]
    kept,rejected=asyncio.run(rules.gate_actions(actions,definitions))
    assert kept==[actions[1]] and len(rejected)==2


def test_optional_values_and_multiplex_rows(monkeypatch):
    calls=mock_ols(monkeypatch)
    columns=[column(),{'name':'comment[collision energy]','requirement':'optional','validators':[
        {'validator_name':'pattern','params':{'pattern':r'^\d+ NCE$'}}]}]
    s=snapshot({**doc('tech','technology'), 'columns': columns})
    tsv='comment[dissociation method]\tcomment[collision energy]\nCID\tbad\nCID\t30 NCE\nCID;ETD\t30 NCE\n'
    result=asyncio.run(validate_table_complete(s,[{'name':'tech'}],tsv))
    assert result['complete'] and not result['valid']
    assert any(i['column']=='comment[collision energy]' and i['level']=='error' for i in result['issues'])
    assert any(i['value']=='CID;ETD' and i['level']=='warning' for i in result['issues'])
    assert len([c for c in calls if c[0]==ontology.OLS_SELECT])==1


def test_unavailable_and_unsupported_rules(monkeypatch):
    async def fail(*a,**k): raise ToolHttpError('offline')
    monkeypatch.setattr(ontology,'get_json',fail)
    s=snapshot({**doc('tech','technology'), 'columns': [column()]})
    result=asyncio.run(validate_table_complete(s,[{'name':'tech'}],'comment[dissociation method]\nCID\n'))
    assert not result['complete'] and any('ontology' in p for p in result['pendingRules'])
    checked=asyncio.run(rules.check_value({'name':'x','validators':[{'validator_name':'future_validator'}]},'abc'))
    assert checked['status']=='incomplete'


def test_omitted_optional_and_reserved_values(monkeypatch):
    async def unexpected(*a,**k): raise AssertionError('should not call OLS')
    monkeypatch.setattr(ontology,'get_json',unexpected)
    c=column()
    assert asyncio.run(rules.check_value(c,'not available'))['status']=='valid'
    c['allow_not_available']=False
    assert asyncio.run(rules.check_value(c,'not available'))['status']=='invalid'
    s=snapshot({**doc('tech','technology'), 'columns': [column(),{'name':'source name','requirement':'required'}]})
    result=asyncio.run(validate_table_complete(s,[{'name':'tech'}],'source name\ns1\n'))
    assert result['complete'] and result['valid']


def test_changed_constraints_and_enums(monkeypatch):
    mock_ols(monkeypatch)
    first=column()
    assert asyncio.run(rules.verify(first,'CID'))['status']=='valid'
    second=deepcopy(first);second['validators'][0]['params']['parent_term']='MS:1000031'
    assert asyncio.run(rules.verify(second,'CID'))['status']=='invalid'
    enum={'name':'sex','validators':[{'validator_name':'values','params':{'values':['male','female','intersex']}}]}
    assert asyncio.run(rules.check_value(enum,'female'))['status']=='valid'
    assert asyncio.run(rules.check_value(enum,'CID'))['status']=='invalid'


@pytest.mark.parametrize('file_name,uri,valid',[
    ('a.raw','https://example.org/raw/a.raw?download=1',True),
    ('a b.raw','ftp://example.org/raw/a%20b.raw',True),
    ('a.raw','https://example.org/raw/b.raw',False),
    ('https://example.org/a.raw','https://example.org/a.raw',False),
    ('a.raw','a.raw',False),
    ('a.raw','not available',True),
])
def test_file_location_contract(file_name,uri,valid):
    s=snapshot({**doc('tech','technology'),'columns':[{'name':'comment[data file]'}]})
    result=asyncio.run(validate_table_complete(s,[{'name':'tech'}],f'comment[data file]\tcomment[file uri]\n{file_name}\t{uri}\n'))
    assert result['complete'] and result['valid'] == valid


def test_required_list_cannot_be_cleared():
    c={**column(),'requirement':'required'}
    action=WizardAction(step='protocol',op='setProtocolValue',args=[c['name'],[],'all'])
    kept,rejected=asyncio.run(rules.gate_actions([action],{c['name']:c}))
    assert not kept and rejected


def test_full_column_name_wins_over_ambiguous_shorthand():
    definitions={name:{'name':name} for name in ('comment[test]','characteristics[test]')}
    assert rules.column_rule(definitions,'comment[test]')['name']=='comment[test]'
    with pytest.raises(ToolHttpError): rules.column_rule(definitions,'test')


@pytest.mark.parametrize('selected', [[], [{'name': 'human', 'version': '1.0.0'}]])
@pytest.mark.parametrize('execution_mode', ['auto', 'manual'])
async def test_setup_can_choose_templates_before_attribute_rules_resolve(monkeypatch, selected, execution_mode):
    import json
    from unittest.mock import AsyncMock
    from app.llm import agent
    from app.llm.client import StreamEvent, ToolCall
    from app.llm.setup_gate import SetupGate
    from app.schemas import ChatRequest, WizardSnapshot
    from app.session import SessionStore
    from app.template_catalog import CatalogError
    from app.tools import templates

    resolver = AsyncMock(side_effect=CatalogError('Select a technology template: A technology layer is required (SDRF layer policy).'))
    monkeypatch.setattr(rules, 'resolve_rules', resolver)
    monkeypatch.setattr(templates, '_load_manifest', AsyncMock(return_value={'templates': {'ms-proteomics': {'layer': 'technology'}}}))
    monkeypatch.setattr(SetupGate, 'reason', lambda self: None)
    monkeypatch.setattr(agent, 'get_session_store', SessionStore)

    class Client:
        def __init__(self, settings): self.calls = 0
        async def stream(self, messages, tools):
            self.calls += 1
            if self.calls == 1:
                yield StreamEvent(type='tool_calls', tool_calls=[ToolCall('setup', 'propose_wizard_actions', json.dumps({
                    'actions': [{'op': 'setTechnologyTemplate', 'argsJson': '["ms-proteomics"]'}],
                    'automation': {'status': 'ready', 'issues': [], 'notes': []},
                }))])
            else:
                yield StreamEvent(type='token', text='Technology selected.')
    monkeypatch.setattr(agent, 'LlmClient', Client)
    events = [event async for event in agent.run_agent(ChatRequest(
        sessionId='initial-template-selection', executionMode=execution_mode, focusStep='setup', mode='step', messages=[],
        wizardState=WizardSnapshot(templateSnapshotId='a'*40+':1', selectedTemplates=selected, currentStepId='setup'),
    ))]
    assert not [event for event in events if event['type'] == 'error']
    assert events[-1]['type'] == 'done'
    assert events[-1]['result']['actions'][0]['op'] == 'setTechnologyTemplate'
    if execution_mode == 'auto': assert events[-1]['result']['automation']['status'] == 'ready'
    resolver.assert_not_awaited()


@pytest.mark.parametrize('focus', ['samples', 'runs-files', 'protocol', 'review'])
async def test_later_steps_still_require_resolved_template_rules(monkeypatch, focus):
    from unittest.mock import AsyncMock, Mock
    from app.llm import agent
    from app.schemas import ChatRequest, WizardSnapshot
    from app.template_catalog import CatalogError
    resolver = AsyncMock(side_effect=CatalogError('Select a technology template.'))
    monkeypatch.setattr(rules, 'resolve_rules', resolver)
    client = Mock()
    monkeypatch.setattr(agent, 'LlmClient', lambda settings: client)
    events = [event async for event in agent.run_agent(ChatRequest(
        sessionId='missing-template-later-step', executionMode='auto', focusStep=focus, messages=[],
        wizardState=WizardSnapshot(templateSnapshotId='a'*40+':1', selectedTemplates=[], currentStepId=focus),
    ))]
    assert len(events) == 1 and events[0]['type'] == 'error'
    assert 'Template rules unavailable' in events[0]['text']
    resolver.assert_awaited_once()
    client.stream.assert_not_called()


@pytest.mark.parametrize('name,args', [
    ('search_ontology', {'column': 'instrument', 'query': 'Q Exactive', 'ontologies': ['ms']}),
    ('verify_ontology_term', {'column': 'instrument', 'accession': 'MS:1001911'}),
])
def test_ontology_tools_refuse_missing_template_context(monkeypatch, name, args):
    import json
    async def unexpected(*a, **k): raise AssertionError('No unscoped OLS lookup is allowed')
    monkeypatch.setattr(ontology, 'get_json', unexpected)
    result = json.loads(asyncio.run(registry.dispatch(name, args, 'strict-templates')))
    assert 'resolve templates' in result['error']


@pytest.mark.parametrize('candidate,parent,valid', [
    (term(), 'MS:1000044', True),
    (term(), 'MS:1000031', False),
    (term(is_obsolete=True), 'MS:1000044', False),
    (term(ontology_name='pride'), 'MS:1000044', False),
])
def test_accession_tool_enforces_the_target_yaml_rule(monkeypatch, candidate, parent, valid):
    mock_ols(monkeypatch, [candidate], parent)
    async def run():
        token = rules.active_rules.set({'comment[dissociation method]': column()})
        try:
            return await registry._verify_ontology_term({
                'column': 'dissociation method', 'accession': 'MS:1000133', 'expectedLabel': 'CID'}, 'test')
        finally: rules.active_rules.reset(token)
    result = asyncio.run(run())
    assert result['valid'] is valid
    assert result['column'] == 'comment[dissociation method]'


def test_accession_tool_requires_column_and_rejects_label_mismatch(monkeypatch):
    import json
    mock_ols(monkeypatch)
    async def run():
        token = rules.active_rules.set({'comment[dissociation method]': column()})
        try:
            missing = json.loads(await registry.dispatch('verify_ontology_term', {'accession': 'MS:1000133'}, 'test'))
            assert 'column' in missing['error']
            wrong = await registry._verify_ontology_term({'column': 'dissociation method',
                'accession': 'MS:1000133', 'expectedLabel': 'wrong label'}, 'test')
            assert not wrong['valid']
        finally: rules.active_rules.reset(token)
    asyncio.run(run())


def test_search_candidates_are_filtered_by_yaml_parent_and_obsolete_status(monkeypatch):
    mock_ols(monkeypatch, [term(), term(is_obsolete=True), term(ontology_name='pride'),
        term(obo_id='MS:1000044', label='dissociation method')])
    result = asyncio.run(rules.search(column(), 'dissociation'))
    assert [t['id'] for t in result['terms']] == ['MS:1000133']


async def test_agent_cannot_propose_attribute_values_without_yaml_context(monkeypatch):
    import json
    from app.llm import agent
    from app.llm.client import StreamEvent, ToolCall
    from app.schemas import ChatRequest, WizardSnapshot
    from app.session import SessionStore
    monkeypatch.setattr(agent, 'get_session_store', SessionStore)
    class Client:
        def __init__(self, settings): self.calls = 0
        async def stream(self, messages, tools):
            self.calls += 1
            if self.calls == 1:
                yield StreamEvent(type='tool_calls', tool_calls=[ToolCall('value', 'propose_wizard_actions', json.dumps({
                    'actions': [{'op': 'addCharacteristicChoice', 'argsJson': '["characteristics[organism]", "not available"]'}],
                }))])
            else:
                assert any('no rule in the selected templates' in str(m.get('content')) for m in messages)
                yield StreamEvent(type='token', text='Select templates before adding attributes.')
    monkeypatch.setattr(agent, 'LlmClient', Client)
    events = [event async for event in agent.run_agent(ChatRequest(sessionId='no-rules', focusStep='samples', messages=[],
        wizardState=WizardSnapshot(currentStepId='samples', characteristicColumns=['characteristics[organism]'])))]
    assert not [event for event in events if event['type'] == 'actions']
    assert events[-1]['result']['actions'] == []
