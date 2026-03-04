# Domo Agent Swarm

**Multi-Agent AI Analytics Platform for Domo Pro Code**

A fully self-contained application that runs inside Domo's Pro Code environment. It provides a swarm of 20 specialist AI agents (plus an always-on Orchestrator) that can analyze any datasets connected through your app's `manifest.json`.

---

## Quick Start

### 1. Create a New Domo Pro Code App

1. In Domo, go to **Asset Library → New → App → Custom App**.
2. Choose **Pro Code** as the app type.
3. Name your app (e.g., "Agent Swarm").

### 2. Copy Files Into the Project

Place these four files into the root of your Pro Code project:

```
your-app/
├── index.html      ← Entry point
├── app.js          ← Agent logic (BaseAgent, 20 specialists, Orchestrator, UI)
├── app.css         ← Styles
└── manifest.json   ← Auto-managed by Domo (dataset mappings)
```

> **Note:** `domo.js` is provided automatically by the Domo runtime — you do **not** need to include it yourself. The `<script src="domo.js">` tag in `index.html` will resolve at runtime.

### 3. Connect Datasets

In the Domo app editor, click **Data** and add one or more datasets. Domo will auto-generate (or update) your `manifest.json` with entries like:

```json
{
  "name": "Agent Swarm",
  "version": "1.0.0",
  "mapping": [
    {
      "dataSetId": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      "alias": "sales_data",
      "fields": ["date", "rep", "amount", "stage", "region"]
    },
    {
      "dataSetId": "ffffffff-1111-2222-3333-444444444444",
      "alias": "financials",
      "fields": ["period", "account", "debit", "credit", "entity"]
    }
  ]
}
```

Each `alias` becomes the key the app uses to fetch data via `domo.get('/data/v1/<alias>')`.

### 4. Publish & Use

Click **Publish** in the Pro Code editor. The app will load your datasets automatically and display them in the sidebar.

---

## Architecture

```
┌──────────────┐
│  User Query   │
└──────┬───────┘
       │
       ▼
┌──────────────┐     single agent      ┌──────────────┐
│  UI Controller├─────────────────────►│ Specialist    │
│               │                      │ Agent (1 of 20)│
│               │     multi-agent      └──────────────┘
│               ├─────────┐
└──────────────┘          │
                          ▼
                ┌──────────────────┐
                │  Orchestrator    │
                │  (plan → route   │
                │   → synthesize)  │
                └────────┬─────────┘
                         │
              ┌──────────┼──────────┐
              ▼          ▼          ▼
         ┌────────┐ ┌────────┐ ┌────────┐
         │Agent A │ │Agent B │ │Agent C │
         └───┬────┘ └───┬────┘ └───┬────┘
             │          │          │
             └──────────┼──────────┘
                        ▼
               ┌──────────────────┐
               │  Orchestrator    │
               │  Synthesis       │
               └──────────────────┘
```

### Key Classes

| Class | Purpose |
|-------|---------|
| `BaseAgent` | Core agent class. Builds prompts from system instructions + dataset context + user query, calls Domo AI. |
| `OrchestratorAgent` | Decomposes multi-agent queries into sub-tasks, routes to specialists, synthesizes outputs. |
| `AgentRegistry` | Singleton map of all 20 specialist agents + orchestrator. |
| `DatasetManager` | Reads `manifest.json`, fetches dataset rows via `domo.get()`, caches results. |
| `UIController` | Manages sidebar, agent selection, query input, result rendering, and workflow progress. |

---

## Specialist Agents (20)

| # | Agent | Domain | Key Capabilities |
|---|-------|--------|-----------------|
| 1 | **Financial Analyst** | Finance & Accounting | P&L, balance sheet, variance analysis, ratios |
| 2 | **Sales Intelligence** | Sales & Revenue | Pipeline, win/loss, territory, quota attainment |
| 3 | **Marketing Analytics** | Marketing & Growth | Campaign ROI, attribution, lead gen, spend |
| 4 | **HR & People Analytics** | Human Resources | Attrition, compensation, engagement, DEI |
| 5 | **Supply Chain Optimizer** | Supply Chain | Inventory, logistics, procurement, demand planning |
| 6 | **Customer Success** | Customer Experience | Churn, health scores, NPS/CSAT, lifecycle |
| 7 | **Risk & Compliance** | Risk Management | Fraud detection, audit, controls, risk scoring |
| 8 | **Data Quality Auditor** | Data Governance | Profiling, completeness, duplicates, outliers |
| 9 | **Executive Briefing** | C-Suite Advisory | KPI summaries, board prep, strategic narratives |
| 10 | **Forecasting & Trends** | Predictive Analytics | Time series, seasonality, projections, scenarios |
| 11 | **Operations Efficiency** | Operations | Throughput, bottlenecks, cycle time, SLA |
| 12 | **Revenue Operations** | RevOps | ARR/MRR, billing, pricing, revenue recognition |
| 13 | **IT Infrastructure** | IT Operations | Uptime, incidents, capacity, MTTR |
| 14 | **Product Analytics** | Product Management | Feature adoption, retention, engagement, funnels |
| 15 | **Healthcare Analytics** | Health & Clinical | Outcomes, readmissions, cost, quality metrics |
| 16 | **Real Estate Analytics** | Property & Assets | Valuations, occupancy, NOI, market comps |
| 17 | **E-Commerce Analytics** | Digital Commerce | Conversion, cart abandonment, product mix, AOV |
| 18 | **Manufacturing & QC** | Manufacturing | Yield, OEE, defect rate, downtime, quality |
| 19 | **ESG & Sustainability** | ESG | Carbon, energy, water, social, governance |
| 20 | **Competitive Intelligence** | Strategy & Market | Market share, benchmarking, SWOT, positioning |

---

## How It Works

### Single-Agent Mode
Select **one** agent → type your question → click **Run**.
The selected agent receives the full dataset context and your query, then returns a structured markdown response.

### Multi-Agent Mode
Select **two or more** agents → type your question → click **Run**.
The workflow automatically engages the Orchestrator:

1. **Plan** – The Orchestrator analyzes your query and decomposes it into sub-tasks, one per selected agent.
2. **Execute** – All specialist agents run their sub-tasks in parallel.
3. **Synthesize** – The Orchestrator combines all specialist outputs into a unified executive summary with prioritized action items.

### Keyboard Shortcut
Press **Ctrl+Enter** (or **Cmd+Enter** on Mac) to run the query.

---

## Domo AI API Reference

The app uses the Domo AI Service via the internal proxy:

### Text Generation (Primary)
```
POST /domo/ai/v1/text/generation
{
  "input": "<full prompt string>",
  "model": "domo.domo_ai.domogpt-medium-v2.1:anthropic",
  "promptTemplate": { "template": "${input}" }
}
```

### Data Retrieval
```
GET /data/v1/<alias>?limit=5000&fields=field1,field2
```
Returns JSON array of row objects.

### Manifest
```
GET /manifest.json
```
Returns the dataset mapping configuration managed by Domo.

---

## Customization

### Adding a New Agent

1. Add a new entry to the `AGENT_DEFS` array in `app.js`:

```javascript
{
  id: 'my-agent',
  name: 'My Custom Agent',
  role: 'My Domain',
  icon: 'fa-solid fa-star',           // Any Font Awesome 6 icon
  colorClass: 'agent-color-financial', // Reuse or add a new CSS class
  description: 'What this agent does.',
  specialties: ['Keyword1', 'Keyword2'],
  suggestedQueries: ['Example question 1?'],
  systemPrompt: `Your detailed system prompt here...`,
}
```

2. (Optional) Add a matching color class in `app.css`:

```css
.agent-color-my-agent {
  background: linear-gradient(135deg, #color1, #color2);
  color: #fff;
}
```

### Changing the AI Model

Update the `model` property in any agent definition, or change the default in the `BaseAgent` constructor:

```javascript
this.model = def.model || 'domo.domo_ai.domogpt-medium-v2.1:anthropic';
```

Available models depend on your Domo instance configuration.

---

## CDN Dependencies

| Library | Version | Purpose |
|---------|---------|---------|
| [Inter Font](https://fonts.google.com/specimen/Inter) | Latest | UI typography |
| [Font Awesome 6](https://fontawesome.com/) | 6.5.1 | Icons |
| [Marked.js](https://marked.js.org/) | Latest | Markdown → HTML |
| [DOMPurify](https://github.com/cure53/DOMPurify) | 3.0.6 | HTML sanitization |

All loaded via CDN in `index.html`. No build step or bundler required.

---

## File Structure

```
index.html   – App shell, CDN imports, DOM structure
app.css      – Full styling (dark theme, agent colors, animations)
app.js       – All application logic:
               ├── Logger
               ├── Helpers (sanitize, extract, toast, loading)
               ├── BaseAgent (Domo AI integration)
               ├── AGENT_DEFS (20 specialist definitions)
               ├── OrchestratorAgent (plan/synthesize)
               ├── AgentRegistry
               ├── DatasetManager (manifest + data fetch)
               ├── UIController (DOM events + rendering)
               └── Bootstrap (init)
readme.md    – This file
```

---

## Preview Mode

If you open `index.html` directly in a browser (without Domo), the app detects that `domo.js` is missing and runs in **preview mode** with a mock proxy. All AI calls return placeholder text so you can verify the UI works correctly before deploying to Domo.

---

## Troubleshooting

- **No datasets showing:** Make sure you've added datasets in the Domo app editor. The `manifest.json` must contain a `mapping` array.
- **AI calls failing:** Check the browser console for error details. Ensure your Domo instance has AI services enabled.
- **Agents not appearing:** Verify `app.js` loads without syntax errors (check console). The agent list is built from the `AGENT_DEFS` array.
- **Run button disabled:** Both a query and at least one selected agent are required.
