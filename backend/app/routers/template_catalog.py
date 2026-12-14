"""Public template catalogue; independent of LLM configuration."""
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from ..template_catalog import get_catalog, CatalogError

router = APIRouter(prefix="/api/template-catalog", tags=["templates"])

class TemplateRef(BaseModel):
    name: str
    version: str | None = None

class Selection(BaseModel):
    snapshotId: str
    selectedTemplates: list[TemplateRef] = Field(default_factory=list, max_length=100)
    preview: bool = False
    availability: bool = True

@router.get('/status')
async def status():
    return {"service": "template-catalog"}

@router.post('/revalidate')
async def revalidate():
    try: return await get_catalog().revalidate()
    except CatalogError as exc: raise HTTPException(503, str(exc)) from exc

@router.get('/snapshots/{snapshot_id}')
async def snapshot(snapshot_id: str):
    try: return (await get_catalog().get(snapshot_id)).public()
    except (CatalogError, ValueError) as exc: raise HTTPException(422, str(exc)) from exc

@router.post('/resolve')
async def resolve(selection: Selection):
    try:
        snapshot = await get_catalog().get(selection.snapshotId)
        return snapshot.resolve([ref.model_dump(exclude_none=True) for ref in selection.selectedTemplates],
                                preview=selection.preview, availability=selection.availability)
    except (CatalogError, ValueError) as exc: raise HTTPException(422, str(exc)) from exc

class TableValidation(Selection):
    tsv: str = Field(max_length=10_000_000)

@router.post('/validate-table')
async def validate_table(selection: TableValidation):
    from ..template_validation import validate_table_complete as check
    try:
        snapshot = await get_catalog().get(selection.snapshotId)
        return await check(snapshot, [ref.model_dump(exclude_none=True) for ref in selection.selectedTemplates], selection.tsv)
    except (CatalogError, ValueError) as exc:
        raise HTTPException(422, str(exc)) from exc

class AttributeRequest(Selection):
    column: str = Field(min_length=1, max_length=300)
    query: str = Field(default='', max_length=2000)
    value: str = Field(default='', max_length=10000)

@router.post('/search-attribute')
async def search_attribute(request: AttributeRequest):
    from ..attribute_rules import resolve_rules, column_rule, search
    from ..tools.http import ToolHttpError
    try:
        rules = await resolve_rules(request.snapshotId, [r.model_dump(exclude_none=True) for r in request.selectedTemplates])
        if not request.query.strip(): raise ValueError('Enter a search term.')
        return await search(column_rule(rules, request.column), request.query)
    except (CatalogError, ValueError) as exc: raise HTTPException(422, str(exc)) from exc
    except ToolHttpError as exc: raise HTTPException(503, str(exc)) from exc

@router.post('/validate-attribute')
async def validate_attribute(request: AttributeRequest):
    from ..attribute_rules import resolve_rules, column_rule, check_value
    from ..tools.http import ToolHttpError
    try:
        rules = await resolve_rules(request.snapshotId, [r.model_dump(exclude_none=True) for r in request.selectedTemplates])
        return await check_value(column_rule(rules, request.column), request.value)
    except (CatalogError, ValueError, ToolHttpError) as exc: raise HTTPException(422, str(exc)) from exc
