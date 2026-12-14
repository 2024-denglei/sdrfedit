"""Read-only connectivity check using the backend process's network settings."""
import asyncio
import sys
import time
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.config import get_settings
from app.template_catalog import REPOSITORY
from app.tools.http import USER_AGENT
from app.tools.literature import EPMC_BASE
from app.tools.ontology import OLS_SELECT
from app.tools.pride import PRIDE_API_BASE


async def check(name: str, url: str, marker: bytes) -> bool:
    start = time.monotonic()
    try:
        async with asyncio.timeout(30), httpx.AsyncClient(timeout=25, follow_redirects=True) as client:
            response = await client.get(url, headers={"User-Agent": USER_AGENT})
            ok = response.is_success and marker in response.content
            result = f"HTTP {response.status_code}"
            if response.is_success and not ok:
                result += " unexpected content"
    except (httpx.HTTPError, TimeoutError, httpx.InvalidURL) as error:
        result, ok = type(error).__name__, False
    print(f"{'OK' if ok else 'CHECK':5}  {name:18} {time.monotonic()-start:6.2f}s  {result}", flush=True)
    return ok


async def main() -> bool:
    endpoints = [
        ("PRIDE", f"{PRIDE_API_BASE}/projects/PXD000070/files/all", b'"fileName"'),
        ("OLS", f"{OLS_SELECT}?q=Homo+sapiens&ontology=ncbitaxon&rows=1", b'"docs"'),
        ("Europe PMC", f"{EPMC_BASE}/search?query=EXT_ID:24657495&format=json&pageSize=1", b'"resultList"'),
        ("GitHub templates", f"https://raw.githubusercontent.com/{REPOSITORY}/main/templates.yaml", b"templates:"),
        ("SDRF specification", get_settings().spec_url, b"SDRF"),
    ]
    return all(await asyncio.gather(*(check(*endpoint) for endpoint in endpoints)))


if __name__ == "__main__":
    raise SystemExit(0 if asyncio.run(main()) else 1)
