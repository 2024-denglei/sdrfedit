# SDRF Editor

[License](LICENSE)
[GitHub stars](https://github.com/2024-denglei/sdrfedit/stargazers)

Browser-based editor for the Sample and Data Relationship Format (SDRF): create, edit, validate, and export proteomics sample–data relationship tables. This fork builds on [bigbio/sdrfedit](https://github.com/bigbio/sdrfedit) with an improved **5-step creation wizard** and an optional **wizard AI assistant**.

For a longer walkthrough, see [USER.md](USER.md). See [Wizard quality and review](docs/WIZARD_QUALITY.md) for export checks, AI field locks, review reports and offline comparisons.

## Highlights

- **Main editor** — virtual scrolling for large tables, ontology-aware cells (EBI OLS), TSV / Excel export
- **Creation wizard (5 steps)** — from templates to a draft SDRF ready for review
- **Validation** — pinned template rules and EBI OLS verification through the backend; optional in-browser Pyodide / `sdrf-pipelines`
- **Editor AI recommendations** (optional, frontend-only) — metadata cleanup with your own LLM key
- **Wizard AI assistant** (optional, needs backend) — step-scoped suggestions as one-click Apply cards

## Quick start

### Frontend

```bash
npm install
ng serve
```

Open [http://localhost:4200](http://localhost:4200) .

Production build:

```bash
npm run build
```

Build output lives in `dist/` (committed so CDN / embed deployments stay in sync).

### Template and wizard backend

Template-aware search, value checks, and complete template validation use this FastAPI service. The AI assistant is optional; catalogue and validation endpoints do not need an LLM key. Configure the LLM, MinerU, and specification index only if using the assistant:

```bash
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env          # set LLM_API_KEY and related options
python -m app.rag.build_index # build the specification vector index
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

Health check:

```bash
curl http://127.0.0.1:8000/api/health
```

The editor uses the current site's `/api/` routes by default. Run `scripts/start-backend.sh --reload` from the repository root to use optional host-specific network settings. See [Network and deployment](docs/NETWORK_DEPLOYMENT.md) for proxy settings, runtime backend URLs, and deployment options. See [backend/README.md](backend/README.md) for LLM, embedding, MinerU, and CORS configuration.

## Creation wizard (5 steps)

Sample characteristics and sample values are combined in **Samples & Groups**, where you manage sample names, biological replicates, attributes, and study groups on one page.

| Step                    | What you fill |
| ----------------------- | ------------- |
| 1 Experiment Setup      | Technology / sample / experiment templates + **biological sample count** |
| 2 Samples & Groups      | Source names, biological replicates, characteristic candidates and per-sample values, **study factor names, group labels, and per-sample factor assignments** |
| 3 Runs & Files          | Plex kit, MS-run packing, raw-file pool, **file→run mapping with fraction / technical replicate**, and run-scoped factor assignments |
| 4 Instrument & Protocol | Instrument, cleavage agent, modifications (MS / UNIMOD) |
| 5 Review & Create       | Preview and generate the table into the main editor |


Notes:

- `**sampleCount**` = sum of biological replicates across conditions (distinct biological `source name`s) — not the number of conditions, and not the raw-file count
- **Study factors** and their group labels are defined on Step 2, where sample-scoped factors are also assigned to samples. Run-scoped factors are assigned on Step 3 (**Runs & Files**).
- AI suggestions appear as **cards**; nothing is written until you click Apply

## AI features

### 1. Editor recommendations (no backend)

On an open table, use a browser-configured OpenAI / Anthropic / Gemini / Ollama key to suggest fixes and metadata improvements.

Optional local example index for stronger suggestions:

```bash
git clone https://github.com/bigbio/sdrf-annotated-datasets.git
node scripts/build-sdrf-index.js ./sdrf-annotated-datasets/datasets
```

### 2. Wizard assistant (needs backend)

The chat panel beside **Create New SDRF** supports:

1. **ProteomeXchange accession (PXD…)** — fetch PRIDE metadata and raw names; prefer downloading the paper PDF and parsing it with MinerU into a session document, then propose Apply cards step by step
2. **Specification Q&A** — retrieve from a vector index of the [SDRF specification](https://sdrf.quantms.org/specification.html) with section citations
3. **Your own PDF or pasted methods** — upload or paste, then annotate the same way as (1)

Ontology values are verified server-side through EBI OLS so the model cannot invent accessions.

## Validation


| Mode          | Description                                                             |
| ------------- | ----------------------------------------------------------------------- |
| Template + ontology service | Default; uses the selected template snapshot for format, enum, reserved-value and ontology checks |
| Local browser | Runs `sdrf-pipelines` via Pyodide (`src/assets/wheels/`); ontology checks can contact OLS |


The wizard uses the same attribute rules for sample and protocol candidates, manual saves, AI proposals, and review. Ontology checks verify the label/accession, allowed vocabulary, obsolete status, and any parent constraint declared by the selected template. Template examples are suggestions, not evidence about an experiment. Optional columns are checked when present.

Final validation distinguishes completed checks from incomplete coverage: unsupported validators, unknown custom columns, OLS failures, and request limits remain visible as pending checks. Existing values are preserved. Automatic annotation cannot report completion while checks are pending. Repeated column/value pairs share one ontology check; successful and invalid results are cached for one hour, while network failures are retryable. Template rules retain their pinned snapshot; live OLS content is not version-pinned.

File locations use `comment[data file]` for the file name and `comment[file uri]` for the complete download URL. A built-in file-location check covers older templates that omit the URI column and checks that the URL path ends with the corresponding file name. It checks the URL format, not remote download availability.

## Embedding (CDN)

Embed the committed build (example points at this repo’s `main`; change branch/tag as needed):

```html
<!DOCTYPE html>
<html>
  <head>
    <link
      rel="stylesheet"
      href="https://cdn.jsdelivr.net/gh/2024-denglei/sdrfedit@main/dist/sdrf-editor/browser/styles.css"
    />
  </head>
  <body>
    <app-root></app-root>
    <script
      src="https://cdn.jsdelivr.net/gh/2024-denglei/sdrfedit@main/dist/sdrf-editor/browser/polyfills.js"
      type="module"
    ></script>
    <script
      src="https://cdn.jsdelivr.net/gh/2024-denglei/sdrfedit@main/dist/sdrf-editor/browser/main.js"
      type="module"
    ></script>
  </body>
</html>
```

After frontend changes, rebuild with `npm run build` and commit the updated `dist/`.

## Project structure

```text
src/
├── app/components/sdrf-editor/     # Main editor
├── app/components/sdrf-wizard/     # Creation wizard
├── app/components/wizard-ai-panel/ # Wizard AI chat panel
├── app/core/services/              # Parse, validate, export, wizard state
├── app/core/services/assistant/    # Assistant API + action bridge
└── workers/                        # Pyodide and related workers
backend/                            # Wizard AI FastAPI service
├── app/llm/                        # Agent, prompts, streaming client
├── app/parsing/                    # MinerU PDF parsing
├── app/rag/                        # Spec chunking and retrieval
├── app/tools/                      # PRIDE, literature, OLS, templates
└── tests/
sdrf-proteomics/                    # Local specification / template reference material
```

## Related projects

- Upstream: [bigbio/sdrfedit](https://github.com/bigbio/sdrfedit)
- [SDRF specification site](https://sdrf.quantms.org)
- [proteomics-metadata-standard](https://github.com/bigbio/proteomics-metadata-standard)
- [sdrf-pipelines](https://github.com/bigbio/sdrf-pipelines)
- [sdrf-annotated-datasets](https://github.com/bigbio/sdrf-annotated-datasets)

## Contributing

```bash
git checkout -b feature/my-change
npm install
npm run build
# if you change the backend:
cd backend && pytest
```

Commit your changes; if the frontend bundle changes, include the updated `dist/`.

## License

Apache License 2.0
