"""Expose the same public RAW catalogue used by the annotation assistant."""

from fastapi import APIRouter, Header, HTTPException, Path, Response

from ..session import get_session_store
from ..tools import pride
from ..tools.http import ToolHttpError, UpstreamNotFound, UpstreamTimeout

router = APIRouter(prefix="/api/pride", tags=["pride"])


@router.get("/{accession}/raw-files")
async def raw_files(
    response: Response,
    accession: str = Path(pattern=r"^[Pp][Xx][Dd][0-9]{6,}$", max_length=32),
    session_id: str | None = Header(None, alias="X-Session-Id", min_length=1, max_length=200),
) -> dict:
    accession = accession.upper()
    response.headers["Cache-Control"] = "no-store"
    try:
        if session_id:
            return await get_session_store().fetch_pride_raw_files(session_id, accession, pride.fetch_raw_files)
        return await pride.fetch_raw_files(accession)
    except UpstreamNotFound as exc:
        raise HTTPException(404, f"Project {accession} was not found in PRIDE.") from exc
    except UpstreamTimeout as exc:
        raise HTTPException(504, f"PRIDE timed out while loading {accession}. Try again.") from exc
    except ToolHttpError as exc:
        raise HTTPException(502, f"Could not retrieve the PRIDE file list for {accession}. Try again.") from exc
