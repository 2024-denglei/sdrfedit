"""The browser and chat tool use one session-scoped RAW catalogue."""

import asyncio
import json
from unittest.mock import AsyncMock

import httpx
import pytest

from app.main import app
from app.routers import pride as router
from app.session import SessionStore
from app.tools import pride, registry
from app.tools.http import ToolHttpError, UpstreamNotFound, UpstreamTimeout

PATH = '/api/pride/PXD000070/raw-files'


@pytest.fixture
async def client(monkeypatch):
    store = SessionStore()
    monkeypatch.setattr(registry, 'get_session_store', lambda: store)
    monkeypatch.setattr(router, 'get_session_store', lambda: store)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url='http://test', headers={'X-Session-Id': 'test-chat'}) as client:
        yield client


async def test_shared_lookup_preserves_classification_and_urls(client, monkeypatch):
    url = 'ftp://ftp.pride.ebi.ac.uk/pride/data/archive/2014/04/PXD000070/run.raw'
    lookup = AsyncMock(return_value={'_embedded': {'files': [
        {'fileName': 'run.raw', 'fileCategory': {'value': 'RAW'}, 'publicFileLocations': [url]},
        {'fileName': 'run.raw'}, {'fileName': 'result.raw', 'fileCategory': 'RESULT'},
        {'fileName': 'second.d.tar.gz'}, {'fileName': 'extra.dat'},
    ]}})
    monkeypatch.setattr(pride, 'get_json', lookup)
    response, tool = await asyncio.gather(client.get(PATH.lower()), registry.dispatch(
        'get_pride_raw_files', {'accession': 'PXD000070'}, 'test-chat'))
    assert response.status_code == 200
    assert response.json() == json.loads(tool)
    assert response.json()['rawFileNames'] == ['run.raw', 'second.d.tar.gz']
    assert response.json()['fileUrls'] == {'run.raw': url}
    assert (await client.get(PATH)).json() == response.json()
    assert lookup.await_count == 1
    await client.get(PATH, headers={'X-Session-Id': 'other-chat'})
    assert lookup.await_count == 2


@pytest.mark.parametrize('error,status', [
    (UpstreamNotFound(), 404), (UpstreamTimeout(), 504), (ToolHttpError(), 502),
])
async def test_distinct_errors_are_not_cached(client, monkeypatch, error, status):
    lookup = AsyncMock(side_effect=[error, {'bad': 'payload'}, []])
    monkeypatch.setattr(pride, 'get_json', lookup)
    assert (await client.get(PATH.replace('PXD000070', 'INVALID'))).status_code == 422
    assert (await client.get(PATH)).status_code == status
    assert (await client.get(PATH)).status_code == 502
    assert (await client.get(PATH)).json()['rawFileCount'] == 0


async def test_transient_failures_retried(client, monkeypatch):
    get = AsyncMock(side_effect=[httpx.ReadTimeout('slow'), httpx.Response(503),
                                 httpx.Response(200, json=[{'fileName': 'a.raw'}])])
    original = httpx.AsyncClient.get
    async def request(self, url, **kwargs):
        if url == PATH:
            return await original(self, url, **kwargs)
        return await get(url, **kwargs)
    monkeypatch.setattr(httpx.AsyncClient, 'get', request)
    monkeypatch.setattr(asyncio, 'sleep', AsyncMock())
    assert (await client.get(PATH)).json()['rawFileNames'] == ['a.raw']
    assert get.await_count == 3
