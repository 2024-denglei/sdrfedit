"""Shared resolved-template context for agent protocol tests."""
from unittest.mock import AsyncMock, Mock

import pytest

from app import attribute_rules
from app.schemas import WizardSnapshot
from test_template_catalog import snapshot, doc


@pytest.fixture
def protocol_yaml_snapshot(monkeypatch):
    name = 'comment[precursor mass tolerance]'
    definition = {**doc('test-protocol', 'technology'), 'columns': [
        {'name': name, 'requirement': 'recommended', 'validators': [
            {'validator_name': 'number_with_unit', 'params': {'units': ['ppm', 'Da'], 'min': 0}},
        ]},
    ]}
    catalog_snapshot = snapshot(definition)
    monkeypatch.setattr(attribute_rules, 'get_catalog', lambda: Mock(get=AsyncMock(return_value=catalog_snapshot)))
    return WizardSnapshot(templateSnapshotId=catalog_snapshot.snapshot_id,
        selectedTemplates=[{'name': 'test-protocol', 'version': '1.0.0'}],
        protocolColumns=[{'name': name, 'requirement': 'recommended'}])
