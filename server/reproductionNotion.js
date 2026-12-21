import { Client, APIResponseError } from '@notionhq/client';
import { readPapyrusConfig } from './todoistConfig.js';

// Sends papers to the Notion database "Reproduction Letters" (the Reproduce toggle).
// Token: NOTION_TOKEN, falling back to NOTION_API_KEY, same as idea-cli. Only read from the environment,
// never written to a file or logged.
// Database: built-in "Reproduction Letters" IDs below, so nothing needs setting up. Optional overrides,
// strongest first: READXIV_NOTION_REPRO_DATABASE_ID / READXIV_NOTION_REPRO_DATA_SOURCE_ID env vars, then
// notionReproDatabaseId / notionReproDataSourceId in ~/.papyrus/config.json.
const DEFAULT_DATABASE_ID = '415f4dfa-12a3-80fa-bc0d-df3b0b2e2816';
const DEFAULT_DATA_SOURCE_ID = '415f4dfa-12a3-80a7-8045-000b133fc229';

const COLUMNS = {
  name: 'Name',
  status: 'Status',
  arxivId: 'arXiv ID',
  paper: 'Paper',
  authors: 'Authors',
  code: 'Code',
  added: 'Added',
};
const STATUS_VALUE = 'To reproduce';
const NOTION_TEXT_LIMIT = 2000;

// An error the UI can show as-is. `status` is the HTTP status the route returns.
export class ReproduceError extends Error {
  constructor(message, status = 502, code = 'notion_error') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function getNotionToken() {
  const token = (process.env.NOTION_TOKEN ?? process.env.NOTION_API_KEY ?? '').trim();
  if (!token) {
    // Windows gives a process its environment when it starts, so a NOTION_TOKEN set (setx, System
    // settings) after ReadXiv or its terminal was opened never reaches it, and `npm run dev` restarts
    // inherit the same old environment.
    throw new ReproduceError(
      "The ReadXiv server can't see NOTION_TOKEN. It was probably started before the token was set. Quit ReadXiv completely (and close the terminal running npm run dev), open a new terminal, and start it again.",
      503,
      'no_token'
    );
  }
  return token;
}

function getReproductionDatabaseIds() {
  const file = readPapyrusConfig();
  const envDatabaseId = process.env.READXIV_NOTION_REPRO_DATABASE_ID?.trim();
  const envDataSourceId = process.env.READXIV_NOTION_REPRO_DATA_SOURCE_ID?.trim();
  const databaseId = envDatabaseId || file.notionReproDatabaseId || DEFAULT_DATABASE_ID;
  // A database override without its data source: look the data source up from the database instead of
  // pairing it with the built-in one.
  const databaseOverridden = databaseId !== DEFAULT_DATABASE_ID;
  const dataSourceId = envDataSourceId || file.notionReproDataSourceId || (databaseOverridden ? null : DEFAULT_DATA_SOURCE_ID);
  return { databaseId, dataSourceId };
}

// Turns Notion API errors into messages that say what to fix. "Not found" from Notion almost always
// means the integration hasn't been given access to the database.
function explainNotionError(error) {
  if (error instanceof ReproduceError) return error;
  if (error instanceof APIResponseError) {
    if (error.code === 'unauthorized') {
      return new ReproduceError('Notion rejected the token in NOTION_TOKEN. Check that it is still valid.', 502, 'bad_token');
    }
    if (error.code === 'object_not_found' || error.code === 'restricted_resource') {
      return new ReproduceError(
        'Your Notion integration is not shared with "Reproduction Letters". In Notion, open the database, then ••• → Connections, and add the integration.',
        502,
        'not_shared'
      );
    }
    if (error.code === 'rate_limited') {
      return new ReproduceError('Notion is rate-limiting requests. Try again in a minute.', 503, 'rate_limited');
    }
    return new ReproduceError(`Notion error: ${error.message}`, 502, error.code || 'notion_error');
  }
  return new ReproduceError(`Could not reach Notion: ${error.message}`, 502, 'network');
}

// One client and one schema lookup per server process; the schema is re-read if a write fails.
let cachedClient = null;
let cachedSchema = null;

function getClient() {
  if (!cachedClient) cachedClient = new Client({ auth: getNotionToken() });
  return cachedClient;
}

// Reads the data source's columns and checks the ones we write exist.
// Returns { dataSourceId, title, types: { columnName: notionType } }.
async function loadSchema() {
  if (cachedSchema) return cachedSchema;
  const client = getClient();
  let { databaseId, dataSourceId } = getReproductionDatabaseIds();
  if (!dataSourceId) {
    const database = await client.databases.retrieve({ database_id: databaseId });
    dataSourceId = database.data_sources?.[0]?.id;
    if (!dataSourceId) throw new ReproduceError('The "Reproduction Letters" database has no data source.', 502, 'no_data_source');
  }
  const dataSource = await client.dataSources.retrieve({ data_source_id: dataSourceId });
  const types = Object.fromEntries(Object.entries(dataSource.properties || {}).map(([name, prop]) => [name, prop.type]));
  const missing = Object.values(COLUMNS).filter((name) => !types[name]);
  if (missing.length) {
    throw new ReproduceError(`"Reproduction Letters" is missing columns: ${missing.join(', ')}.`, 502, 'missing_columns');
  }
  const title = (dataSource.title || []).map((part) => part.plain_text).join('') || 'Reproduction Letters';
  cachedSchema = { dataSourceId, title, types };
  return cachedSchema;
}

// Builds one Notion property value for the column's actual type, so Status works whether it is a
// Notion "status" or "select" column, and text columns work as rich text or url.
function propertyValue(type, value) {
  if (value == null || value === '') {
    if (type === 'url') return { url: null };
    if (type === 'rich_text') return { rich_text: [] };
    return undefined;
  }
  const text = String(value).slice(0, NOTION_TEXT_LIMIT);
  switch (type) {
    case 'title': return { title: [{ text: { content: text } }] };
    case 'rich_text': return { rich_text: [{ text: { content: text } }] };
    case 'url': return { url: text };
    case 'status': return { status: { name: text } };
    case 'select': return { select: { name: text } };
    case 'date': return { date: { start: text } };
    default: return undefined;
  }
}

// Code column: the first GitHub repo linked in the abstract, if any. ReadXiv doesn't store repos.
function findCodeUrl(paper) {
  const match = String(paper.abstract || '').match(/https?:\/\/github\.com\/[\w.-]+\/[\w.-]+/i);
  return match ? match[0].replace(/[.)]+$/, '') : null;
}

function localDateString(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Checks the token, the sharing and the columns without writing anything. Used by the setup check route.
export async function checkReproductionSetup() {
  cachedSchema = null;
  try {
    const schema = await loadSchema();
    return { ok: true, database: schema.title, columns: Object.values(COLUMNS).map((name) => `${name} (${schema.types[name]})`) };
  } catch (error) {
    throw explainNotionError(error);
  }
}

// Makes sure "Reproduction Letters" has a row for this paper. If a row with the same arXiv ID exists,
// it is reused and nothing is written. Returns { url, created }.
export async function ensureReproductionRow(paper) {
  try {
    const client = getClient();
    const { dataSourceId, types } = await loadSchema();
    const arxivId = String(paper.id);

    // Skip duplicates: look for an existing row with this arXiv ID first.
    const filterKind = types[COLUMNS.arxivId] === 'title' ? 'title' : 'rich_text';
    const existing = await client.dataSources.query({
      data_source_id: dataSourceId,
      filter: { property: COLUMNS.arxivId, [filterKind]: { equals: arxivId } },
      page_size: 1,
    });
    if (existing.results?.length) return { url: existing.results[0].url, created: false };

    const values = {
      [COLUMNS.name]: paper.title || arxivId,
      [COLUMNS.status]: STATUS_VALUE,
      [COLUMNS.arxivId]: arxivId,
      [COLUMNS.paper]: paper.source === 'arxiv' || !paper.url ? `https://arxiv.org/abs/${arxivId}` : paper.url,
      [COLUMNS.authors]: paper.authors || '',
      [COLUMNS.code]: findCodeUrl(paper),
      [COLUMNS.added]: localDateString(),
    };
    const properties = {};
    for (const [name, value] of Object.entries(values)) {
      const built = propertyValue(types[name], value);
      if (built !== undefined) properties[name] = built;
    }

    const page = await client.pages.create({
      parent: { type: 'data_source_id', data_source_id: dataSourceId },
      properties,
    });
    return { url: page.url, created: true };
  } catch (error) {
    cachedSchema = null;
    throw explainNotionError(error);
  }
}
