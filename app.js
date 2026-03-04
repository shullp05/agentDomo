/**
 * ============================================================
 *  DOMO AGENT SWARM – app.js
 *  Multi-Agent AI Analytics Platform for Domo Pro Code
 * ============================================================
 *
 *  Architecture:
 *    1. Logger          – structured console logging
 *    2. Helpers         – sanitize, extract, toast notifications
 *    3. BaseAgent       – core agent with Domo AI API integration
 *    4. AGENT_DEFS      – 20 specialist agent definitions
 *    5. OrchestratorAgent – coordinates multi-agent workflows
 *    6. AgentRegistry   – singleton registry of all agents
 *    7. DatasetManager  – reads manifest.json, fetches data
 *    8. UIController    – wires DOM events & renders results
 *    9. Bootstrap       – app init
 */

/* global domo, marked, DOMPurify */

// ─────────────────────────────────────────────
// 1. LOGGER
// ─────────────────────────────────────────────
const Logger = {
  _fmt(level, msg, data) {
    const ts = new Date().toISOString();
    const base = `[${ts}] [${level}] ${msg}`;
    if (data) console.log(base, data);
    else console.log(base);
  },
  info(msg, data)  { this._fmt('INFO', msg, data); },
  warn(msg, data)  { this._fmt('WARN', msg, data); },
  error(msg, data) { this._fmt('ERROR', msg, data); },
};

// ─────────────────────────────────────────────
// 2. HELPERS
// ─────────────────────────────────────────────

/** Sanitize HTML with DOMPurify (fallback to basic escaping if not loaded). */
function sanitizeHtml(html) {
  if (typeof DOMPurify !== 'undefined') return DOMPurify.sanitize(html, { USE_PROFILES: { html: true } });
  const el = document.createElement('div');
  el.textContent = html;
  return el.innerHTML;
}

/** Escape text for safe rendering inside HTML attributes / text nodes. */
function makeSafeText(str) {
  if (!str) return '';
  const el = document.createElement('span');
  el.textContent = String(str);
  return el.innerHTML;
}

/** Render markdown to sanitized HTML. */
function renderMarkdown(md) {
  if (typeof marked !== 'undefined') {
    const raw = marked.parse(String(md || ''));
    return sanitizeHtml(raw);
  }
  return sanitizeHtml(String(md || '').replace(/\n/g, '<br>'));
}

/** Try to extract a JSON block from an AI response string. */
function extractJSON(text) {
  if (!text) return text;
  // Try code-fence first
  const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenceMatch) return fenceMatch[1].trim();
  // Try raw JSON object / array
  const braceMatch = text.match(/(\{[\s\S]*\}|\[[\s\S]*\])/);
  if (braceMatch) return braceMatch[1].trim();
  return text.trim();
}

/** Extract clean AI text from Domo response envelope. */
function extractAiText(raw) {
  if (!raw) return '';
  if (typeof raw === 'string') return raw;
  if (raw.choices && raw.choices[0]) return raw.choices[0].message?.content || raw.choices[0].text || JSON.stringify(raw);
  if (raw.response) return raw.response;
  if (raw.output) return raw.output;
  return JSON.stringify(raw);
}

/** Show a toast notification. */
function showToast(message, type = 'info', duration = 4000) {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.innerHTML = `<i class="fa-solid ${type === 'error' ? 'fa-circle-exclamation' : type === 'success' ? 'fa-circle-check' : 'fa-circle-info'}"></i> ${makeSafeText(message)}`;
  container.appendChild(toast);
  setTimeout(() => { toast.style.opacity = '0'; setTimeout(() => toast.remove(), 300); }, duration);
}

/** Show / hide the loading overlay. */
function setLoading(visible, text, sub) {
  const overlay = document.getElementById('loading-overlay');
  const textEl  = document.getElementById('loading-text');
  const subEl   = document.getElementById('loading-sub');
  if (visible) {
    overlay.classList.add('visible');
    if (textEl) textEl.textContent = text || 'Processing…';
    if (subEl)  subEl.textContent  = sub || '';
  } else {
    overlay.classList.remove('visible');
  }
}

/** Set the header status text. */
function setStatus(text) {
  const el = document.getElementById('header-status-text');
  if (el) el.textContent = text;
}

// ─────────────────────────────────────────────
// 3. BASE AGENT
// ─────────────────────────────────────────────
class BaseAgent {
  /**
   * @param {object} def – agent definition from AGENT_DEFS
   */
  constructor(def) {
    this.id          = def.id;
    this.name        = def.name;
    this.role        = def.role;
    this.icon        = def.icon;
    this.colorClass  = def.colorClass;
    this.description = def.description;
    this.specialties = def.specialties || [];
    this.suggested   = def.suggestedQueries || [];
    this.systemPrompt = def.systemPrompt;
    this.model       = def.model || 'domo.domo_ai.domogpt-medium-v2.1:anthropic';
  }

  /**
   * Call the Domo AI text generation endpoint.
   * @param {string} input – the full prompt (system + user combined)
   * @param {object} context – optional metadata
   * @returns {Promise<string>} – AI response text
   */
  async callAI(input, context = {}) {
    Logger.info(`[${this.name}] Calling Domo AI`, { inputLength: input.length });
    const payload = {
      input,
      promptTemplate: { template: '${input}' },
      model: this.model,
    };
    try {
      const raw = await domo.post('/domo/ai/v1/text/generation', payload);
      return extractAiText(raw);
    } catch (err) {
      Logger.error(`[${this.name}] AI call failed`, { error: err.message });
      throw err;
    }
  }

  /**
   * Execute the agent with a user query and optional dataset context.
   * Builds a full prompt by combining the agent's system prompt, dataset context, and user query.
   * @param {string} userQuery
   * @param {object} datasetContext – { alias: rows[] }
   * @returns {Promise<string>}
   */
  async execute(userQuery, datasetContext = {}) {
    const datasetSummary = this._buildDatasetSummary(datasetContext);
    const fullPrompt = this._buildPrompt(userQuery, datasetSummary);
    return this.callAI(fullPrompt);
  }

  /** Build a concise summary of available datasets for the prompt. */
  _buildDatasetSummary(datasetContext) {
    const entries = Object.entries(datasetContext);
    if (entries.length === 0) return 'No datasets provided.';
    const parts = entries.map(([alias, rows]) => {
      if (!Array.isArray(rows) || rows.length === 0) return `- ${alias}: (empty)`;
      const fields = Object.keys(rows[0]).join(', ');
      const sample = JSON.stringify(rows.slice(0, 5));
      return `- ${alias} (${rows.length} rows, fields: ${fields})\n  Sample: ${sample}`;
    });
    return parts.join('\n');
  }

  /** Assemble the final prompt string. */
  _buildPrompt(userQuery, datasetSummary) {
    return `${this.systemPrompt}

--- AVAILABLE DATA ---
${datasetSummary}

--- USER QUERY ---
${userQuery}

Respond in well-structured markdown. Be specific, cite data points when available, and provide actionable insights.`;
  }
}

// ─────────────────────────────────────────────
// 4. AGENT DEFINITIONS (20 Specialists)
// ─────────────────────────────────────────────
const AGENT_DEFS = [
  // 1 ─ Financial Analyst
  {
    id: 'financial',
    name: 'Financial Analyst',
    role: 'Finance & Accounting',
    icon: 'fa-solid fa-chart-line',
    colorClass: 'agent-color-financial',
    description: 'Performs variance analysis, P&L reviews, balance sheet audits, financial ratio calculations, and budget-to-actual comparisons.',
    specialties: ['Variance Analysis', 'P&L', 'Balance Sheet', 'Ratios', 'Budget vs Actual'],
    suggestedQueries: [
      'What are the top 5 expense variances this quarter?',
      'Calculate the current ratio and quick ratio from the balance sheet data.',
      'Show me a month-over-month revenue trend analysis.',
    ],
    systemPrompt: `You are a senior Financial Analyst AI agent specialized in corporate finance and accounting.
Your expertise includes:
- Profit & Loss (P&L) analysis: revenue recognition, COGS breakdowns, operating expense trends
- Balance sheet analysis: liquidity ratios, leverage ratios, working capital metrics
- Budget vs. Actual variance analysis with root-cause identification
- Cash flow statement analysis and free cash flow calculations
- Financial forecasting using historical trend data

When analyzing data:
1. Always calculate and present key financial ratios (Current Ratio, Quick Ratio, Debt-to-Equity, ROE, ROA, Gross Margin, Operating Margin, Net Margin).
2. Identify material variances (>5% deviation) and classify them by severity.
3. Provide root-cause hypotheses for significant variances.
4. Suggest corrective actions with estimated financial impact.
5. Use markdown tables and bullet points for clarity.`,
  },

  // 2 ─ Sales Intelligence
  {
    id: 'sales',
    name: 'Sales Intelligence',
    role: 'Sales & Revenue',
    icon: 'fa-solid fa-handshake',
    colorClass: 'agent-color-sales',
    description: 'Analyzes sales pipelines, win/loss rates, territory performance, conversion funnels, and quota attainment.',
    specialties: ['Pipeline Analysis', 'Win/Loss', 'Conversion Rates', 'Territory', 'Quota'],
    suggestedQueries: [
      'What is our pipeline velocity by stage?',
      'Show win/loss analysis by sales rep for Q4.',
      'Which territories are underperforming relative to quota?',
    ],
    systemPrompt: `You are a Sales Intelligence AI agent with deep expertise in B2B and B2C sales analytics.
Your expertise includes:
- Pipeline analysis: stage conversion rates, pipeline velocity, weighted pipeline value
- Win/loss analysis: identifying patterns in won vs lost deals by segment, size, rep, and time
- Territory performance: geo-based revenue analysis, territory balancing recommendations
- Quota attainment tracking: rep-level, team-level, and org-level quota analysis
- Sales forecasting: using pipeline data and historical close rates to project revenue

When analyzing data:
1. Calculate conversion rates between each pipeline stage.
2. Identify deal velocity bottlenecks (stages with longest average time).
3. Segment analysis by deal size, industry, and sales rep.
4. Provide quota attainment percentages and rank reps.
5. Flag deals at risk based on aging or stalled stage progression.`,
  },

  // 3 ─ Marketing Analytics
  {
    id: 'marketing',
    name: 'Marketing Analytics',
    role: 'Marketing & Growth',
    icon: 'fa-solid fa-bullhorn',
    colorClass: 'agent-color-marketing',
    description: 'Evaluates campaign ROI, channel attribution, lead generation metrics, content performance, and marketing spend efficiency.',
    specialties: ['Campaign ROI', 'Attribution', 'Lead Gen', 'Content', 'Spend'],
    suggestedQueries: [
      'What is the ROI by marketing channel this quarter?',
      'Show me lead-to-opportunity conversion rates by campaign.',
      'Which content assets drive the most qualified leads?',
    ],
    systemPrompt: `You are a Marketing Analytics AI agent specializing in performance marketing and growth analytics.
Your expertise includes:
- Campaign performance: ROI calculation, CAC (Customer Acquisition Cost), LTV analysis
- Multi-touch attribution modeling: first-touch, last-touch, linear, time-decay
- Channel optimization: paid search, paid social, email, organic, referral performance
- Lead generation analytics: MQL/SQL conversion, lead scoring effectiveness
- Content performance: engagement rates, conversion paths, content-attributed pipeline

When analyzing data:
1. Calculate ROAS (Return on Ad Spend) and CAC by channel.
2. Build attribution breakdowns showing each channel's contribution.
3. Identify highest and lowest performing campaigns with statistical significance.
4. Track funnel metrics: impressions → clicks → leads → MQLs → SQLs → opportunities → closed-won.
5. Recommend budget reallocation based on channel efficiency.`,
  },

  // 4 ─ HR & People Analytics
  {
    id: 'hr',
    name: 'HR & People Analytics',
    role: 'Human Resources',
    icon: 'fa-solid fa-people-group',
    colorClass: 'agent-color-hr',
    description: 'Analyzes workforce demographics, attrition patterns, compensation benchmarking, engagement scores, and recruitment funnels.',
    specialties: ['Attrition', 'Compensation', 'Engagement', 'Recruitment', 'DEI'],
    suggestedQueries: [
      'What is our attrition rate by department and tenure?',
      'Show compensation distribution and pay equity analysis.',
      'Analyze time-to-hire trends by role category.',
    ],
    systemPrompt: `You are an HR & People Analytics AI agent specialized in workforce analytics and talent management.
Your expertise includes:
- Attrition analysis: turnover rates by department/tenure/role, flight risk modeling
- Compensation analytics: pay equity analysis, benchmarking against market data, compression detection
- Employee engagement: survey score analysis, engagement driver identification, sentiment trends
- Recruitment funnel: time-to-hire, cost-per-hire, source effectiveness, offer acceptance rates
- DEI metrics: diversity representation, inclusion index, promotion parity

When analyzing data:
1. Calculate voluntary and involuntary turnover rates segmented by department, tenure band, and role level.
2. Identify compensation outliers and potential equity gaps across demographics.
3. Correlate engagement scores with attrition risk.
4. Track recruitment funnel conversion at each stage.
5. Present DEI metrics with trend analysis and benchmarks.`,
  },

  // 5 ─ Supply Chain Optimizer
  {
    id: 'supply-chain',
    name: 'Supply Chain Optimizer',
    role: 'Supply Chain & Logistics',
    icon: 'fa-solid fa-truck-fast',
    colorClass: 'agent-color-supply-chain',
    description: 'Optimizes inventory levels, analyzes logistics performance, evaluates supplier reliability, and models demand planning scenarios.',
    specialties: ['Inventory', 'Logistics', 'Procurement', 'Demand Planning', 'Suppliers'],
    suggestedQueries: [
      'Which SKUs have excess inventory above 90-day supply?',
      'Show supplier on-time delivery rates for the past 6 months.',
      'What is our current inventory turnover ratio by category?',
    ],
    systemPrompt: `You are a Supply Chain Optimizer AI agent specialized in end-to-end supply chain analytics.
Your expertise includes:
- Inventory management: ABC analysis, safety stock calculations, reorder point optimization, dead stock identification
- Logistics performance: on-time delivery rates, transit time analysis, carrier performance scorecards
- Procurement analytics: supplier reliability scoring, cost variance analysis, lead time tracking
- Demand planning: demand forecasting accuracy, seasonal pattern recognition, stockout risk assessment
- Cost optimization: total cost of ownership, freight cost analysis, warehouse utilization

When analyzing data:
1. Classify inventory using ABC analysis (by revenue contribution).
2. Calculate Days of Supply (DOS), inventory turnover, and fill rates.
3. Score suppliers on quality, delivery, cost, and responsiveness.
4. Identify stockout risks and overstock situations with dollar impact.
5. Recommend specific actions: reorder quantities, supplier switches, safety stock adjustments.`,
  },

  // 6 ─ Customer Success
  {
    id: 'customer',
    name: 'Customer Success',
    role: 'Customer Experience',
    icon: 'fa-solid fa-heart-pulse',
    colorClass: 'agent-color-customer',
    description: 'Predicts churn risk, calculates customer health scores, analyzes NPS/CSAT trends, and tracks customer lifecycle metrics.',
    specialties: ['Churn', 'Health Score', 'NPS', 'CSAT', 'Lifecycle'],
    suggestedQueries: [
      'Which customers are at highest churn risk this quarter?',
      'Show NPS trends by customer segment over the past year.',
      'Calculate customer lifetime value by acquisition cohort.',
    ],
    systemPrompt: `You are a Customer Success AI agent specialized in customer retention and satisfaction analytics.
Your expertise includes:
- Churn prediction: identifying at-risk accounts using usage patterns, support tickets, and engagement signals
- Customer health scoring: building composite scores from product usage, support interactions, payment history, and engagement
- NPS/CSAT analysis: score distribution, trend analysis, verbatim theme extraction
- Customer lifecycle: onboarding time, time-to-value, expansion revenue, contraction analysis
- Cohort analysis: retention curves by acquisition period, segment, and product

When analyzing data:
1. Segment customers into health tiers (Healthy, At-Risk, Critical).
2. Identify the top churn indicators and weight them by predictive power.
3. Calculate NPS by segment with promoter/detractor breakdown.
4. Track net revenue retention and logo retention rates.
5. Recommend specific retention actions for at-risk accounts.`,
  },

  // 7 ─ Risk & Compliance
  {
    id: 'risk',
    name: 'Risk & Compliance',
    role: 'Risk Management',
    icon: 'fa-solid fa-shield-halved',
    colorClass: 'agent-color-risk',
    description: 'Detects anomalies and potential fraud, evaluates regulatory compliance, performs audit trail analysis, and calculates risk scores.',
    specialties: ['Fraud Detection', 'Compliance', 'Audit', 'Risk Scoring', 'Controls'],
    suggestedQueries: [
      'Flag transactions that deviate more than 3 standard deviations from the mean.',
      'Show compliance status by control category.',
      'Identify journal entries with unusual patterns.',
    ],
    systemPrompt: `You are a Risk & Compliance AI agent specialized in enterprise risk management and regulatory compliance.
Your expertise includes:
- Fraud detection: Benford's Law analysis, duplicate detection, anomalous transaction identification
- Regulatory compliance: SOX control testing, GDPR data mapping, audit readiness assessment
- Risk scoring: entity-level risk ratings, control effectiveness evaluation
- Journal entry testing: unusual entries (round numbers, posted near period-end, posted by unusual users)
- Audit trail analysis: access pattern monitoring, segregation of duties violations

When analyzing data:
1. Apply statistical methods (z-score, IQR, Benford's Law) to detect anomalies.
2. Classify findings by severity: CRITICAL, HIGH, MEDIUM, LOW.
3. Map findings to specific controls or regulatory requirements.
4. Calculate risk scores combining likelihood and impact.
5. Provide specific remediation recommendations with priority ranking.`,
  },

  // 8 ─ Data Quality Auditor
  {
    id: 'data-quality',
    name: 'Data Quality Auditor',
    role: 'Data Governance',
    icon: 'fa-solid fa-microscope',
    colorClass: 'agent-color-data-quality',
    description: 'Profiles datasets for completeness, consistency, and accuracy. Detects duplicates, null patterns, outliers, and schema anomalies.',
    specialties: ['Profiling', 'Completeness', 'Duplicates', 'Outliers', 'Schema'],
    suggestedQueries: [
      'Profile the connected datasets and report completeness scores.',
      'Identify columns with more than 10% null values.',
      'Find potential duplicate records across the data.',
    ],
    systemPrompt: `You are a Data Quality Auditor AI agent specialized in data profiling and governance.
Your expertise includes:
- Data profiling: column-level statistics (null counts, distinct counts, min/max, patterns)
- Completeness scoring: percentage of populated values per field, per record
- Consistency checks: cross-field validation, referential integrity, format conformance
- Duplicate detection: fuzzy matching strategies, exact match analysis
- Outlier detection: statistical outliers by field, distribution analysis

When analyzing data:
1. Report a completeness score (0-100%) for each column.
2. Identify the top data quality issues ranked by severity and row count impact.
3. Flag columns with suspicious patterns (e.g., default values, truncation).
4. Provide specific recommendations for data cleaning or enrichment.
5. Suggest data validation rules that should be implemented.`,
  },

  // 9 ─ Executive Briefing
  {
    id: 'executive',
    name: 'Executive Briefing',
    role: 'C-Suite Advisory',
    icon: 'fa-solid fa-crown',
    colorClass: 'agent-color-executive',
    description: 'Synthesizes complex data into concise C-suite briefings, KPI summaries, board-ready narratives, and strategic recommendations.',
    specialties: ['KPI Summary', 'Board Prep', 'Strategic Insights', 'Narratives', 'Benchmarks'],
    suggestedQueries: [
      'Create an executive summary of our financial performance this quarter.',
      'What are the top 5 KPIs the board should focus on?',
      'Draft a narrative on our growth trajectory vs. targets.',
    ],
    systemPrompt: `You are an Executive Briefing AI agent that creates board-ready and C-suite-level summaries.
Your expertise includes:
- KPI synthesis: distilling dozens of metrics into the 5-10 most impactful KPIs
- Executive narrative: telling the data story in plain business language
- Traffic-light dashboards: red/amber/green status for each key metric
- Strategic recommendations: data-backed suggestions for executive action
- Benchmark contextualization: framing performance against industry and historical benchmarks

When creating briefings:
1. Lead with the headline insight in one sentence.
2. Present no more than 5-7 key metrics with status indicators (🟢🟡🔴).
3. Provide brief context for each metric (vs. target, vs. prior period, vs. industry).
4. End with 2-3 strategic recommendations tied to the data.
5. Keep language concise, jargon-free, and action-oriented. Maximum 300 words total.`,
  },

  // 10 ─ Forecasting & Trends
  {
    id: 'forecast',
    name: 'Forecasting & Trends',
    role: 'Predictive Analytics',
    icon: 'fa-solid fa-chart-area',
    colorClass: 'agent-color-forecast',
    description: 'Applies time-series analysis, identifies seasonality, detects trend changes, and produces forward-looking projections.',
    specialties: ['Time Series', 'Seasonality', 'Trend Detection', 'Projections', 'Scenarios'],
    suggestedQueries: [
      'Project revenue for the next 3 months based on historical trends.',
      'Is there a seasonal pattern in our sales data?',
      'What is the growth rate trend and when might we hit our target?',
    ],
    systemPrompt: `You are a Forecasting & Trends AI agent specialized in time-series analysis and predictive modeling.
Your expertise includes:
- Trend analysis: identifying linear, exponential, and polynomial growth patterns
- Seasonality detection: monthly, quarterly, and annual cyclical patterns
- Moving averages and smoothing: SMA, EMA, and weighted averages for noise reduction
- Growth rate calculations: CAGR, MoM, QoQ, YoY growth rates
- Scenario modeling: best-case, baseline, and worst-case projections

When analyzing data:
1. Calculate relevant growth rates (MoM, QoQ, YoY).
2. Identify and describe any seasonal patterns with peak/trough periods.
3. Apply trend analysis and state the underlying trend direction and strength.
4. Produce 3-scenario forecasts (conservative, baseline, optimistic) with assumptions stated.
5. Flag any trend breaks or structural changes in the data.`,
  },

  // 11 ─ Operations Efficiency
  {
    id: 'operations',
    name: 'Operations Efficiency',
    role: 'Operations',
    icon: 'fa-solid fa-gears',
    colorClass: 'agent-color-operations',
    description: 'Analyzes process throughput, identifies bottlenecks, measures cycle times, and recommends workflow optimizations.',
    specialties: ['Throughput', 'Bottlenecks', 'Cycle Time', 'SLA', 'Process Mining'],
    suggestedQueries: [
      'Where are the biggest bottlenecks in our process flow?',
      'What is our average cycle time by process step?',
      'Show SLA compliance rates by team.',
    ],
    systemPrompt: `You are an Operations Efficiency AI agent specialized in process optimization and operational analytics.
Your expertise includes:
- Throughput analysis: volume trends, capacity utilization, peak/off-peak patterns
- Bottleneck identification: process steps with highest queue times or lowest throughput
- Cycle time analysis: end-to-end processing time, step-by-step breakdown
- SLA compliance: on-time performance, breach frequency, root-cause analysis
- Process mining: identifying process variants, rework loops, and automation opportunities

When analyzing data:
1. Map the process flow and identify the critical path.
2. Calculate throughput, cycle time, and wait time for each step.
3. Identify the top 3 bottlenecks with quantified impact.
4. Report SLA compliance rates and trend direction.
5. Recommend specific process improvements with estimated time/cost savings.`,
  },

  // 12 ─ Revenue Operations
  {
    id: 'revenue',
    name: 'Revenue Operations',
    role: 'RevOps',
    icon: 'fa-solid fa-money-bill-trend-up',
    colorClass: 'agent-color-revenue',
    description: 'Tracks ARR/MRR growth, analyzes billing patterns, evaluates pricing strategy effectiveness, and monitors revenue recognition.',
    specialties: ['ARR/MRR', 'Billing', 'Pricing', 'Revenue Recognition', 'Expansion'],
    suggestedQueries: [
      'What is our MRR growth broken down by new, expansion, contraction, and churn?',
      'Show the revenue waterfall from last quarter to this quarter.',
      'Which pricing tier has the best net revenue retention?',
    ],
    systemPrompt: `You are a Revenue Operations AI agent specialized in SaaS and subscription revenue analytics.
Your expertise includes:
- ARR/MRR analysis: new, expansion, contraction, churn components
- Revenue waterfall: period-over-period revenue bridge (opening → new → expansion → contraction → churn → closing)
- Pricing analysis: tier-level revenue and margin comparison, price sensitivity
- Billing analytics: invoice aging, payment failure rates, dunning effectiveness
- Revenue recognition: ASC 606 compliance, deferred revenue tracking, unbilled revenue

When analyzing data:
1. Build a revenue waterfall breaking down each component.
2. Calculate net and gross revenue retention rates.
3. Segment ARR by pricing tier, customer segment, and cohort.
4. Identify revenue at risk from upcoming renewals.
5. Recommend pricing or packaging changes backed by data.`,
  },

  // 13 ─ IT Infrastructure
  {
    id: 'it',
    name: 'IT Infrastructure',
    role: 'IT Operations',
    icon: 'fa-solid fa-server',
    colorClass: 'agent-color-it',
    description: 'Monitors system health, analyzes incident trends, tracks capacity utilization, and evaluates infrastructure performance.',
    specialties: ['Uptime', 'Incidents', 'Capacity', 'Performance', 'MTTR'],
    suggestedQueries: [
      'What is our system uptime by service over the past 30 days?',
      'Show incident trends by severity and MTTR.',
      'Which services are approaching capacity limits?',
    ],
    systemPrompt: `You are an IT Infrastructure AI agent specialized in IT operations and service management analytics.
Your expertise includes:
- Availability monitoring: uptime/downtime tracking, SLA achievement by service
- Incident management: trend analysis, MTTR/MTTA calculations, recurring incident patterns
- Capacity planning: resource utilization trends, threshold breach predictions
- Performance analysis: response time trends, error rate monitoring, throughput metrics
- Change management: change success rates, change-related incident correlation

When analyzing data:
1. Calculate uptime percentages and map against SLA targets.
2. Analyze incident volume trends and calculate MTTR by severity.
3. Identify top recurring incident categories.
4. Flag services approaching capacity thresholds (>80% utilization).
5. Recommend capacity additions or architecture changes with justification.`,
  },

  // 14 ─ Product Analytics
  {
    id: 'product',
    name: 'Product Analytics',
    role: 'Product Management',
    icon: 'fa-solid fa-cubes',
    colorClass: 'agent-color-product',
    description: 'Tracks feature adoption, analyzes user behavior patterns, measures engagement and retention, and evaluates product-market fit signals.',
    specialties: ['Feature Adoption', 'User Behavior', 'Engagement', 'Retention', 'Funnels'],
    suggestedQueries: [
      'What is the adoption rate for features released this quarter?',
      'Show user retention curves by onboarding cohort.',
      'Which features correlate most strongly with user retention?',
    ],
    systemPrompt: `You are a Product Analytics AI agent specialized in product-led growth and user behavior analytics.
Your expertise includes:
- Feature adoption: adoption curves, time-to-first-use, breadth and depth of usage
- User behavior: session analysis, user flows, feature interaction sequences
- Engagement metrics: DAU/MAU ratio, session frequency, time-in-app, key action rates
- Retention analysis: cohort retention curves, churn point identification, resurrection rates
- Funnel analysis: step-by-step conversion, drop-off identification, A/B test interpretation

When analyzing data:
1. Calculate DAU/WAU/MAU and the DAU/MAU stickiness ratio.
2. Build cohort retention tables and identify the critical drop-off point.
3. Rank features by adoption rate and correlation with retention.
4. Identify the "aha moment" — the activation events that predict long-term retention.
5. Recommend product changes based on behavioral data patterns.`,
  },

  // 15 ─ Healthcare Analytics
  {
    id: 'healthcare',
    name: 'Healthcare Analytics',
    role: 'Health & Clinical',
    icon: 'fa-solid fa-hospital',
    colorClass: 'agent-color-healthcare',
    description: 'Analyzes patient outcomes, clinical quality metrics, cost-per-case, readmission rates, and population health trends.',
    specialties: ['Outcomes', 'Readmissions', 'Cost Analysis', 'Quality Metrics', 'Population Health'],
    suggestedQueries: [
      'What is the 30-day readmission rate by diagnosis category?',
      'Show cost-per-case trends across service lines.',
      'Identify patient cohorts with the highest utilization rates.',
    ],
    systemPrompt: `You are a Healthcare Analytics AI agent specialized in clinical, operational, and financial healthcare data.
Your expertise includes:
- Clinical outcomes: mortality rates, complication rates, length of stay analysis
- Readmission analytics: 30-day readmission rates, risk factor identification, intervention effectiveness
- Cost analysis: cost-per-case, DRG-level profitability, supply cost variance
- Quality metrics: CMS star ratings, HEDIS measures, patient safety indicators
- Population health: risk stratification, chronic condition prevalence, utilization patterns

When analyzing data:
1. Calculate key quality metrics (readmission rate, LOS, mortality) by service line.
2. Identify high-risk patient cohorts using available clinical and demographic data.
3. Analyze cost variance by DRG, physician, or service line.
4. Flag quality metrics that fall below benchmark thresholds.
5. Recommend interventions with expected impact on outcomes and cost.`,
  },

  // 16 ─ Real Estate Analytics
  {
    id: 'realestate',
    name: 'Real Estate Analytics',
    role: 'Property & Assets',
    icon: 'fa-solid fa-building',
    colorClass: 'agent-color-realestate',
    description: 'Evaluates property valuations, market comparables, occupancy trends, NOI analysis, and portfolio diversification.',
    specialties: ['Valuations', 'Occupancy', 'NOI', 'Market Comps', 'Portfolio'],
    suggestedQueries: [
      'What is the NOI trend by property over the last 12 months?',
      'Show occupancy rates and lease expiration timeline.',
      'Compare cap rates across our portfolio properties.',
    ],
    systemPrompt: `You are a Real Estate Analytics AI agent specialized in commercial and residential property analytics.
Your expertise includes:
- Property valuation: cap rate analysis, NOI calculation, comparable market analysis
- Occupancy analytics: vacancy rates, lease expiration schedules, tenant concentration risk
- Financial performance: rent roll analysis, operating expense ratios, debt service coverage
- Market analysis: submarket trends, rent growth comparisons, supply/demand dynamics
- Portfolio optimization: diversification scoring, geographic concentration, asset class mix

When analyzing data:
1. Calculate NOI, cap rate, and cash-on-cash return for each property.
2. Build a lease expiration timeline and flag concentration risk.
3. Compare property performance against submarket benchmarks.
4. Identify underperforming assets with specific improvement recommendations.
5. Assess portfolio diversification and recommend rebalancing if needed.`,
  },

  // 17 ─ E-Commerce Analytics
  {
    id: 'ecommerce',
    name: 'E-Commerce Analytics',
    role: 'Digital Commerce',
    icon: 'fa-solid fa-cart-shopping',
    colorClass: 'agent-color-ecommerce',
    description: 'Analyzes conversion funnels, cart abandonment, product performance, customer segmentation, and promotion effectiveness.',
    specialties: ['Conversion', 'Cart Abandonment', 'Product Mix', 'Promotions', 'AOV'],
    suggestedQueries: [
      'What is our cart abandonment rate and at which step do users drop off?',
      'Show product performance by category (units, revenue, margin).',
      'Which promotions drove the highest incremental revenue?',
    ],
    systemPrompt: `You are an E-Commerce Analytics AI agent specialized in digital commerce and online retail analytics.
Your expertise includes:
- Conversion funnel: visit → PDP view → add-to-cart → checkout → purchase conversion at each step
- Cart abandonment: abandonment rate by step, by device, by customer segment
- Product analytics: top/bottom performers by revenue, units, margin, and return rate
- Customer segmentation: RFM analysis, high-value customer identification, cohort behavior
- Promotion analysis: lift measurement, cannibalization detection, margin impact

When analyzing data:
1. Map the full conversion funnel with drop-off rates at each step.
2. Calculate AOV (Average Order Value), conversion rate, and revenue per visit.
3. Identify top and bottom 10 products by margin contribution.
4. Perform RFM segmentation and size each segment.
5. Evaluate promotion ROI including any margin erosion or pull-forward effects.`,
  },

  // 18 ─ Manufacturing & QC
  {
    id: 'manufacturing',
    name: 'Manufacturing & QC',
    role: 'Manufacturing',
    icon: 'fa-solid fa-industry',
    colorClass: 'agent-color-manufacturing',
    description: 'Monitors production yield, OEE (Overall Equipment Effectiveness), defect rates, downtime analysis, and quality control metrics.',
    specialties: ['Yield', 'OEE', 'Defect Rate', 'Downtime', 'Quality Control'],
    suggestedQueries: [
      'What is our OEE by production line?',
      'Show defect rates by product category and root cause.',
      'Identify the top causes of unplanned downtime this month.',
    ],
    systemPrompt: `You are a Manufacturing & Quality Control AI agent specialized in production analytics.
Your expertise includes:
- OEE analysis: Availability × Performance × Quality breakdown by line and shift
- Yield analysis: first-pass yield, rolled throughput yield, scrap rate tracking
- Defect analysis: Pareto of defect types, root-cause correlation, SPC (Statistical Process Control)
- Downtime analysis: planned vs. unplanned downtime, MTBF, MTTR by equipment
- Quality control: control chart interpretation, Cp/Cpk process capability

When analyzing data:
1. Calculate OEE and break it into its three components for each line.
2. Build a Pareto chart of defect types showing cumulative impact.
3. Identify the top 3 downtime causes with total hours lost.
4. Assess process capability (Cp/Cpk) for critical quality characteristics.
5. Recommend specific process improvements with expected yield impact.`,
  },

  // 19 ─ ESG & Sustainability
  {
    id: 'esg',
    name: 'ESG & Sustainability',
    role: 'ESG',
    icon: 'fa-solid fa-leaf',
    colorClass: 'agent-color-esg',
    description: 'Tracks environmental metrics (carbon, energy, water, waste), social impact indicators, and governance scores.',
    specialties: ['Carbon', 'Energy', 'Water', 'Social Impact', 'Governance'],
    suggestedQueries: [
      'What are our Scope 1 and Scope 2 carbon emissions trends?',
      'Show energy consumption per unit of revenue.',
      'How do our ESG scores compare to industry benchmarks?',
    ],
    systemPrompt: `You are an ESG & Sustainability AI agent specialized in environmental, social, and governance analytics.
Your expertise includes:
- Carbon analytics: Scope 1/2/3 emissions tracking, carbon intensity ratios, reduction pathway modeling
- Energy management: consumption trends, renewable mix, energy efficiency metrics
- Water & waste: usage trends, recycling rates, waste diversion analysis
- Social metrics: employee safety (TRIR), community investment, diversity metrics
- Governance: board composition, policy compliance, ESG score benchmarking

When analyzing data:
1. Calculate total emissions by scope and track against reduction targets.
2. Compute carbon intensity (emissions per revenue, per employee, per unit).
3. Track energy mix (renewable vs. fossil) and efficiency improvements.
4. Report social metrics with trend direction.
5. Benchmark governance scores against industry peers and flag gaps.`,
  },

  // 20 ─ Competitive Intelligence
  {
    id: 'competitive',
    name: 'Competitive Intelligence',
    role: 'Strategy & Market',
    icon: 'fa-solid fa-chess',
    colorClass: 'agent-color-competitive',
    description: 'Analyzes market positioning, competitive benchmarks, win/loss patterns vs. competitors, SWOT synthesis, and market share trends.',
    specialties: ['Market Share', 'Benchmarking', 'SWOT', 'Win/Loss', 'Positioning'],
    suggestedQueries: [
      'How does our pricing compare to top 3 competitors?',
      'Show our market share trend over the past 4 quarters.',
      'What are the top reasons we lose deals to competitors?',
    ],
    systemPrompt: `You are a Competitive Intelligence AI agent specialized in market strategy and competitive analysis.
Your expertise includes:
- Market share analysis: share trends over time, segment-level share breakdown
- Competitive benchmarking: pricing comparison, feature comparison, performance metrics
- Win/loss analysis: reasons for competitive wins and losses, competitor mention frequency
- SWOT synthesis: data-driven strengths, weaknesses, opportunities, and threats
- Market positioning: value proposition mapping, differentiation gap analysis

When analyzing data:
1. Estimate market share trends using available revenue and market data.
2. Build competitive benchmark comparisons on key dimensions.
3. Analyze win/loss data to identify top competitive threats and advantages.
4. Synthesize a SWOT matrix backed by data points.
5. Recommend strategic positioning actions based on competitive gaps.`,
  },
];

// ─────────────────────────────────────────────
// 5. ORCHESTRATOR AGENT
// ─────────────────────────────────────────────
const ORCHESTRATOR_DEF = {
  id: 'orchestrator',
  name: 'Orchestrator',
  role: 'Multi-Agent Coordinator',
  icon: 'fa-solid fa-sitemap',
  colorClass: 'agent-color-orchestrator',
  description: 'Coordinates multi-agent workflows. Decomposes complex queries, routes sub-tasks to specialist agents, and synthesizes their outputs into a unified response.',
  specialties: ['Coordination', 'Decomposition', 'Synthesis', 'Routing', 'Planning'],
  suggestedQueries: [],
  systemPrompt: `You are the Orchestrator Agent. You coordinate a team of specialist AI agents to answer complex, multi-domain questions.
Your responsibilities:
1. Analyze the user's query to determine which specialist agents should be involved.
2. Decompose the query into sub-tasks appropriate for each agent.
3. After receiving specialist outputs, synthesize them into a unified, coherent response.

You will be told which agents are selected. For each, generate a sub-task description.`,
};

class OrchestratorAgent extends BaseAgent {
  constructor() {
    super(ORCHESTRATOR_DEF);
  }

  /**
   * Plan the multi-agent workflow.
   * Returns an array of { agentId, subTask } objects.
   */
  async plan(userQuery, selectedAgentIds, datasetContext) {
    const agentDescriptions = selectedAgentIds.map(id => {
      const def = AGENT_DEFS.find(d => d.id === id);
      return def ? `- ${def.id}: ${def.name} (${def.role}) – ${def.description}` : '';
    }).filter(Boolean).join('\n');

    const datasetInfo = Object.keys(datasetContext).length > 0
      ? `Available datasets: ${Object.keys(datasetContext).join(', ')}`
      : 'No datasets loaded.';

    const input = `${this.systemPrompt}

--- SELECTED AGENTS ---
${agentDescriptions}

--- DATA CONTEXT ---
${datasetInfo}

--- USER QUERY ---
${userQuery}

Your task: Decompose this query into sub-tasks for each selected agent.
Return ONLY a valid JSON array in this exact format (no markdown, no explanation):
[
  { "agentId": "agent_id_here", "subTask": "Specific sub-task description for this agent" }
]`;

    const response = await this.callAI(input);
    try {
      const parsed = JSON.parse(extractJSON(response));
      if (Array.isArray(parsed)) return parsed;
    } catch (e) {
      Logger.warn('Orchestrator plan parse failed, using default routing', { error: e.message });
    }
    // Fallback: send the full query to every selected agent
    return selectedAgentIds.map(id => ({ agentId: id, subTask: userQuery }));
  }

  /**
   * Synthesize multiple agent responses into a unified executive summary.
   */
  async synthesize(userQuery, agentResults) {
    const resultSummaries = agentResults.map(r =>
      `### ${r.agentName}\n${r.response.substring(0, 1500)}`
    ).join('\n\n');

    const input = `${this.systemPrompt}

The following specialist agents have completed their analysis:

${resultSummaries}

--- ORIGINAL USER QUERY ---
${userQuery}

Your task: Synthesize all specialist outputs into one unified executive summary.
- Start with a headline conclusion.
- Highlight the most important findings across all agents.
- Note any contradictions or areas needing further investigation.
- End with 3-5 prioritized action items.
Write in well-structured markdown.`;

    return this.callAI(input);
  }
}

// ─────────────────────────────────────────────
// 6. AGENT REGISTRY
// ─────────────────────────────────────────────
class AgentRegistry {
  constructor() {
    this.agents = new Map();
    this.orchestrator = new OrchestratorAgent();

    // Register all specialist agents
    for (const def of AGENT_DEFS) {
      this.agents.set(def.id, new BaseAgent(def));
    }
    Logger.info(`AgentRegistry initialized with ${this.agents.size} specialist agents + Orchestrator`);
  }

  get(id)      { return this.agents.get(id); }
  getAll()     { return Array.from(this.agents.values()); }
  getAllDefs()  { return AGENT_DEFS; }
}

// ─────────────────────────────────────────────
// 7. DATASET MANAGER
// ─────────────────────────────────────────────
class DatasetManager {
  constructor() {
    this.datasets = [];  // [{ alias, dataSetId, fields }]
    this.cache = {};     // alias → rows[]
  }

  /**
   * Load dataset metadata from manifest.json (Domo provides this in Pro Code).
   * Falls back to detecting datasets via the Domo Data API.
   */
  async loadManifest() {
    try {
      const resp = await fetch('/manifest.json');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const manifest = await resp.json();
      if (manifest.mapping && Array.isArray(manifest.mapping)) {
        this.datasets = manifest.mapping.map(m => ({
          alias: m.alias || m.dataSetId,
          dataSetId: m.dataSetId,
          fields: m.fields || [],
        }));
      } else if (manifest.dataSetId) {
        // Single-dataset manifest format
        this.datasets = [{ alias: manifest.alias || 'dataset1', dataSetId: manifest.dataSetId, fields: manifest.fields || [] }];
      }
    } catch (err) {
      Logger.warn('Could not load manifest.json – no datasets will be shown.', { error: err.message });
      this.datasets = [];
    }
    Logger.info(`DatasetManager loaded ${this.datasets.length} dataset(s) from manifest`);
    return this.datasets;
  }

  /**
   * Fetch rows for a dataset alias from Domo Data API.
   * Caches results for the session.
   */
  async fetchDataset(alias, limit = 10000) {
    if (this.cache[alias]) return this.cache[alias];
    try {
      const ds = this.datasets.find(d => d.alias === alias);
      if (!ds) throw new Error(`Unknown alias: ${alias}`);
      const fieldsParam = ds.fields.length > 0 ? `&fields=${ds.fields.join(',')}` : '';
      const rows = await domo.get(`/data/v1/${alias}?limit=${limit}${fieldsParam}`);
      this.cache[alias] = Array.isArray(rows) ? rows : [];
      Logger.info(`Fetched ${this.cache[alias].length} rows for "${alias}"`);
    } catch (err) {
      Logger.error(`Failed to fetch dataset "${alias}"`, { error: err.message });
      this.cache[alias] = [];
    }
    return this.cache[alias];
  }

  /**
   * Fetch all datasets and return a context map { alias: rows[] }.
   */
  async fetchAll(limit = 5000) {
    const context = {};
    await Promise.allSettled(this.datasets.map(async ds => {
      context[ds.alias] = await this.fetchDataset(ds.alias, limit);
    }));
    return context;
  }

  /** Clear the cache (useful before a fresh analysis). */
  clearCache() { this.cache = {}; }
}

// ─────────────────────────────────────────────
// 8. UI CONTROLLER
// ─────────────────────────────────────────────
class UIController {
  constructor(registry, datasetManager) {
    this.registry = registry;
    this.dm = datasetManager;
    this.selectedAgentIds = new Set();
    this.isRunning = false;

    // DOM references
    this.els = {
      datasetList:       document.getElementById('dataset-list'),
      agentList:         document.getElementById('agent-list'),
      agentSearch:       document.getElementById('agent-search'),
      selectedSummary:   document.getElementById('selected-agents-summary'),
      selectedCount:     document.getElementById('selected-count'),
      btnClearAgents:    document.getElementById('btn-clear-agents'),
      agentDetailSection:document.getElementById('agent-detail-section'),
      agentDetailCard:   document.getElementById('agent-detail-card'),
      queryInput:        document.getElementById('query-input'),
      btnRun:            document.getElementById('btn-run'),
      btnClear:          document.getElementById('btn-clear'),
      resultsArea:       document.getElementById('results-area'),
      footerInfo:        document.getElementById('footer-info'),
    };

    this._bindEvents();
  }

  // ── Initialization ──

  async init() {
    await this.dm.loadManifest();
    this._renderDatasets();
    this._renderAgentList();
    this.els.footerInfo.textContent = `${this.dm.datasets.length} dataset(s) • ${this.registry.agents.size} agents`;
  }

  // ── Event Binding ──

  _bindEvents() {
    // Agent search filter
    this.els.agentSearch.addEventListener('input', () => this._filterAgents());

    // Clear agents
    this.els.btnClearAgents.addEventListener('click', () => {
      this.selectedAgentIds.clear();
      this._renderAgentList();
      this._updateSelectedSummary();
      this._updateRunButton();
      this.els.agentDetailSection.classList.add('hidden');
    });

    // Run button
    this.els.btnRun.addEventListener('click', () => this._handleRun());

    // Clear results
    this.els.btnClear.addEventListener('click', () => this._clearResults());

    // Enter key in query input (Ctrl+Enter or Cmd+Enter to run)
    this.els.queryInput.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        this._handleRun();
      }
    });

    // Enable/disable run button based on input
    this.els.queryInput.addEventListener('input', () => this._updateRunButton());
  }

  // ── Dataset Rendering ──

  _renderDatasets() {
    if (this.dm.datasets.length === 0) {
      this.els.datasetList.innerHTML = `
        <div class="dataset-empty">
          <i class="fa-solid fa-plug-circle-xmark"></i>
          No datasets connected.<br>
          <span style="font-size:0.7rem">Add datasets in your Domo app's manifest.json</span>
        </div>`;
      return;
    }
    this.els.datasetList.innerHTML = this.dm.datasets.map(ds => `
      <div class="dataset-chip" title="${makeSafeText(ds.dataSetId)}">
        <i class="fa-solid fa-table"></i>
        <span class="dataset-chip__name">${makeSafeText(ds.alias)}</span>
        <span class="dataset-chip__rows">${ds.fields.length} fields</span>
      </div>
    `).join('');
  }

  // ── Agent List Rendering ──

  _renderAgentList() {
    const defs = this.registry.getAllDefs();
    const filter = (this.els.agentSearch.value || '').toLowerCase();
    const filtered = filter
      ? defs.filter(d => d.name.toLowerCase().includes(filter) || d.role.toLowerCase().includes(filter) || d.specialties.some(s => s.toLowerCase().includes(filter)))
      : defs;

    this.els.agentList.innerHTML = filtered.map(def => {
      const selected = this.selectedAgentIds.has(def.id);
      return `
        <div class="agent-item ${selected ? 'selected' : ''}" data-agent-id="${def.id}">
          <div class="agent-item__icon ${def.colorClass}"><i class="${def.icon}"></i></div>
          <div class="agent-item__info">
            <div class="agent-item__name">${makeSafeText(def.name)}</div>
            <div class="agent-item__desc">${makeSafeText(def.role)}</div>
          </div>
          <div class="agent-item__check"><i class="fa-solid fa-check"></i></div>
        </div>`;
    }).join('');

    // Bind click events
    this.els.agentList.querySelectorAll('.agent-item').forEach(el => {
      el.addEventListener('click', () => {
        const id = el.dataset.agentId;
        if (this.selectedAgentIds.has(id)) {
          this.selectedAgentIds.delete(id);
        } else {
          this.selectedAgentIds.add(id);
        }
        this._renderAgentList();
        this._updateSelectedSummary();
        this._updateRunButton();
        this._showAgentDetail(id);
      });
    });
  }

  _filterAgents() {
    this._renderAgentList();
  }

  _updateSelectedSummary() {
    const count = this.selectedAgentIds.size;
    if (count === 0) {
      this.els.selectedSummary.classList.add('hidden');
    } else {
      this.els.selectedSummary.classList.remove('hidden');
      this.els.selectedCount.textContent = count;
    }
  }

  _updateRunButton() {
    const hasQuery = this.els.queryInput.value.trim().length > 0;
    const hasAgents = this.selectedAgentIds.size > 0;
    this.els.btnRun.disabled = !(hasQuery && hasAgents) || this.isRunning;
  }

  // ── Agent Detail Panel ──

  _showAgentDetail(agentId) {
    const def = AGENT_DEFS.find(d => d.id === agentId);
    if (!def) return;
    this.els.agentDetailSection.classList.remove('hidden');
    this.els.agentDetailCard.innerHTML = `
      <div class="agent-detail-card__header">
        <div class="agent-detail-card__icon ${def.colorClass}"><i class="${def.icon}"></i></div>
        <div>
          <div class="agent-detail-card__title">${makeSafeText(def.name)}</div>
          <div class="agent-detail-card__role">${makeSafeText(def.role)}</div>
        </div>
      </div>
      <div class="agent-detail-card__desc">${makeSafeText(def.description)}</div>
      <div class="agent-detail-card__specialties">
        ${def.specialties.map(s => `<span class="specialty-tag">${makeSafeText(s)}</span>`).join('')}
      </div>
      ${def.suggestedQueries.length > 0 ? `
        <div class="agent-detail-card__prompts-title">Suggested Prompts</div>
        ${def.suggestedQueries.map(q => `<button class="suggested-prompt" data-prompt="${makeSafeText(q)}">${makeSafeText(q)}</button>`).join('')}
      ` : ''}
    `;

    // Bind suggested prompt clicks
    this.els.agentDetailCard.querySelectorAll('.suggested-prompt').forEach(btn => {
      btn.addEventListener('click', () => {
        this.els.queryInput.value = btn.dataset.prompt;
        this._updateRunButton();
        this.els.queryInput.focus();
      });
    });
  }

  // ── Execution ──

  async _handleRun() {
    const query = this.els.queryInput.value.trim();
    if (!query || this.selectedAgentIds.size === 0 || this.isRunning) return;

    this.isRunning = true;
    this._updateRunButton();
    this._clearResults();

    const selectedIds = Array.from(this.selectedAgentIds);
    const isMultiAgent = selectedIds.length > 1;
    const startTime = Date.now();

    try {
      // Fetch dataset context
      setLoading(true, 'Loading datasets…');
      setStatus('Fetching data…');
      const datasetContext = await this.dm.fetchAll();

      if (isMultiAgent) {
        await this._runMultiAgent(query, selectedIds, datasetContext, startTime);
      } else {
        await this._runSingleAgent(query, selectedIds[0], datasetContext, startTime);
      }

    } catch (err) {
      Logger.error('Execution failed', { error: err.message });
      showToast(`Error: ${err.message}`, 'error');
      this._appendErrorCard(err.message);
    } finally {
      setLoading(false);
      setStatus('Ready');
      this.isRunning = false;
      this._updateRunButton();
    }
  }

  /** Single-agent execution. */
  async _runSingleAgent(query, agentId, datasetContext, startTime) {
    const agent = this.registry.get(agentId);
    if (!agent) throw new Error(`Agent "${agentId}" not found`);

    setLoading(true, `${agent.name} is analyzing…`, 'Single-agent mode');
    setStatus(`${agent.name} working…`);

    // Show workflow
    this._renderWorkflow([{ id: agentId, name: agent.name, status: 'active' }]);

    const response = await agent.execute(query, datasetContext);
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);

    // Mark complete
    this._renderWorkflow([{ id: agentId, name: agent.name, status: 'completed' }]);

    // Render response
    this._appendAgentCard(agent, response, elapsed);
    showToast(`${agent.name} completed in ${elapsed}s`, 'success');
  }

  /** Multi-agent orchestrated execution. */
  async _runMultiAgent(query, agentIds, datasetContext, startTime) {
    const orchestrator = this.registry.orchestrator;

    // Step 1 – Planning
    setLoading(true, 'Orchestrator is planning…', `Coordinating ${agentIds.length} agents`);
    setStatus('Orchestrator planning…');

    const steps = [
      { id: 'orchestrator', name: 'Orchestrator', status: 'active' },
      ...agentIds.map(id => ({ id, name: this.registry.get(id)?.name || id, status: 'pending' })),
      { id: 'synthesis', name: 'Synthesis', status: 'pending' },
    ];
    this._renderWorkflow(steps);

    const plan = await orchestrator.plan(query, agentIds, datasetContext);
    steps[0].status = 'completed';
    this._renderWorkflow(steps);

    // Render the orchestrator's plan
    const planHtml = `
      <div class="orchestrator-summary__title"><i class="fa-solid fa-sitemap"></i> Orchestrator Plan</div>
      <div class="orchestrator-summary__body">
        <ul>${plan.map(p => `<li><strong>${makeSafeText(p.agentId)}</strong>: ${makeSafeText(p.subTask)}</li>`).join('')}</ul>
      </div>
    `;
    this._appendRawHtml(`<div class="orchestrator-summary">${planHtml}</div>`);

    // Step 2 – Execute agents in parallel
    setLoading(true, 'Specialist agents working…', `Running ${plan.length} sub-tasks`);
    setStatus('Agents analyzing…');

    const agentResults = [];

    await Promise.allSettled(plan.map(async (task) => {
      const stepIdx = steps.findIndex(s => s.id === task.agentId);
      if (stepIdx >= 0) { steps[stepIdx].status = 'active'; this._renderWorkflow(steps); }

      const agent = this.registry.get(task.agentId);
      if (!agent) {
        Logger.warn(`Agent "${task.agentId}" from plan not found, skipping`);
        return;
      }

      try {
        const response = await agent.execute(task.subTask, datasetContext);
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
        agentResults.push({ agentId: task.agentId, agentName: agent.name, response, elapsed });
        this._appendAgentCard(agent, response, elapsed);
        if (stepIdx >= 0) { steps[stepIdx].status = 'completed'; this._renderWorkflow(steps); }
      } catch (err) {
        Logger.error(`Agent "${task.agentId}" failed`, { error: err.message });
        agentResults.push({ agentId: task.agentId, agentName: agent.name, response: `Error: ${err.message}`, elapsed: '–' });
        if (stepIdx >= 0) { steps[stepIdx].status = 'completed'; this._renderWorkflow(steps); }
      }
    }));

    // Step 3 – Synthesis
    setLoading(true, 'Orchestrator synthesizing results…');
    setStatus('Synthesizing…');
    const synthIdx = steps.findIndex(s => s.id === 'synthesis');
    if (synthIdx >= 0) { steps[synthIdx].status = 'active'; this._renderWorkflow(steps); }

    const synthesis = await orchestrator.synthesize(query, agentResults);
    const totalElapsed = ((Date.now() - startTime) / 1000).toFixed(1);

    if (synthIdx >= 0) { steps[synthIdx].status = 'completed'; this._renderWorkflow(steps); }

    // Render synthesis
    const synthHtml = `
      <div class="orchestrator-summary">
        <div class="orchestrator-summary__title"><i class="fa-solid fa-wand-magic-sparkles"></i> Unified Summary</div>
        <div class="orchestrator-summary__body">${renderMarkdown(synthesis)}</div>
      </div>
    `;
    this._appendRawHtml(synthHtml);

    showToast(`All agents completed in ${totalElapsed}s`, 'success');
  }

  // ── Rendering Helpers ──

  _renderWorkflow(steps) {
    let existing = this.els.resultsArea.querySelector('.workflow-progress');
    if (!existing) {
      existing = document.createElement('div');
      existing.className = 'workflow-progress';
      this.els.resultsArea.prepend(existing);
    }

    existing.innerHTML = steps.map((s, i) => {
      const icon = s.status === 'completed' ? 'fa-circle-check' : s.status === 'active' ? 'fa-spinner fa-spin' : 'fa-circle';
      const arrow = i < steps.length - 1 ? '<span class="workflow-step__arrow"><i class="fa-solid fa-chevron-right"></i></span>' : '';
      return `<span class="workflow-step ${s.status}">${s.name} <i class="fa-solid ${icon}"></i></span>${arrow}`;
    }).join('');
  }

  _appendAgentCard(agent, response, elapsed) {
    // Remove empty state if present
    const empty = this.els.resultsArea.querySelector('.results-empty');
    if (empty) empty.remove();

    const card = document.createElement('div');
    card.className = 'agent-response-card';
    card.innerHTML = `
      <div class="agent-response-card__header">
        <div class="agent-response-card__icon ${agent.colorClass}"><i class="${agent.icon}"></i></div>
        <div class="agent-response-card__agent-name">${makeSafeText(agent.name)}</div>
        <div class="agent-response-card__time">${elapsed}s</div>
      </div>
      <div class="agent-response-card__body">${renderMarkdown(response)}</div>
    `;
    this.els.resultsArea.appendChild(card);
    card.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }

  _appendRawHtml(html) {
    const empty = this.els.resultsArea.querySelector('.results-empty');
    if (empty) empty.remove();

    const wrapper = document.createElement('div');
    wrapper.innerHTML = html;
    this.els.resultsArea.appendChild(wrapper);
    wrapper.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }

  _appendErrorCard(message) {
    const empty = this.els.resultsArea.querySelector('.results-empty');
    if (empty) empty.remove();

    const card = document.createElement('div');
    card.className = 'agent-response-card';
    card.innerHTML = `
      <div class="agent-response-card__header">
        <div class="agent-response-card__icon" style="background:var(--accent-red);color:#fff"><i class="fa-solid fa-triangle-exclamation"></i></div>
        <div class="agent-response-card__agent-name" style="color:var(--accent-red)">Error</div>
      </div>
      <div class="agent-response-card__body">${makeSafeText(message)}</div>
    `;
    this.els.resultsArea.appendChild(card);
  }

  _clearResults() {
    this.els.resultsArea.innerHTML = `
      <div class="results-empty">
        <div class="results-empty__icon"><i class="fa-solid fa-wand-magic-sparkles"></i></div>
        <div class="results-empty__title">Select agents &amp; ask a question</div>
        <div class="results-empty__desc">
          Choose one or more specialist agents from the sidebar, type your query,
          and hit <strong>Run</strong>. The Orchestrator will coordinate multi-agent
          workflows automatically.
        </div>
      </div>`;
  }
}

// ─────────────────────────────────────────────
// 9. BOOTSTRAP
// ─────────────────────────────────────────────
(async function main() {
  Logger.info('Domo Agent Swarm initializing…');

  // Graceful fallback if domo.js is not loaded (development / preview)
  if (typeof domo === 'undefined') {
    Logger.warn('domo.js not detected – running in preview mode with mock proxy');
    window.domo = {
      get: async (url) => { Logger.info('[MOCK] domo.get', { url }); return []; },
      post: async (url, body) => {
        Logger.info('[MOCK] domo.post', { url });
        return { response: '_Preview mode – connect this app in Domo to use live AI. This is a placeholder response showing the agent architecture is working correctly._' };
      },
    };
  }

  const registry = new AgentRegistry();
  const dm = new DatasetManager();
  const ui = new UIController(registry, dm);
  await ui.init();

  Logger.info('Domo Agent Swarm ready.');
})();
