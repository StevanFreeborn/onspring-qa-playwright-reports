import fs from 'fs';
import path from 'path';
import { unzipSync } from 'fflate';

export const TEST_SUMMARY_FILE = 'test-summary.json';
export const REPORT_INDEX_FILE = 'index.html';
export const TEST_SUMMARY_SCHEMA_VERSION = 1;

const MAX_SUMMARY_BYTES = 16 * 1024 * 1024;
const MAX_INDEX_BYTES = 48 * 1024 * 1024;
const MAX_EMBEDDED_REPORT_BYTES = 64 * 1024 * 1024;
const CACHE_LIMIT = 128;
const INFRASTRUCTURE_PROJECT_PATTERN = /(^|[-_])(setup|teardown)$/i;
const REPORT_BASE64_MARKER = 'playwrightReportBase64';
const REPORT_TEMPLATE_MARKER = '<template id="playwrightReportBase64"';
const LEGACY_REPORT_ASSIGNMENT = 'window.playwrightReportBase64';
const BASE64_DATA_PREFIX = 'base64,';

/**
 * @typedef {object} TestCounts
 * @property {number} total The total number of tests.
 * @property {number} expected The number of tests that passed as expected.
 * @property {number} unexpected The number of tests that failed unexpectedly.
 * @property {number} flaky The number of tests that eventually passed after a retry.
 * @property {number} skipped The number of skipped tests.
 */

/**
 * @typedef {object} SummaryTest A compact record of one test result.
 * @property {string} key The stable identity of the test within a project.
 * @property {string|null} testId The Test Id annotation, or the Playwright spec id.
 * @property {string} title The test title.
 * @property {string|null} file The file the test lives in.
 * @property {number|null} line The line the test lives on.
 * @property {string|null} project The project that ran the test.
 * @property {string} outcome The outcome reported by Playwright.
 * @property {number} durationMs The duration of the final attempt in milliseconds.
 * @property {number} retries The number of retries the test needed.
 * @property {Array<string>} tags The tags attached to the test.
 */

/**
 * @typedef {object} TestSummary A compact summary of a single test run.
 * @property {number} schemaVersion The summary schema version.
 * @property {string} generatedAt The ISO timestamp the summary was generated.
 * @property {object} metadata The run metadata.
 * @property {number|null} startTime The run start time in epoch milliseconds.
 * @property {number} durationMs The run duration in milliseconds.
 * @property {TestCounts} stats The run level counts.
 * @property {{[key: string]: TestCounts}} projects The counts grouped by project.
 * @property {Array<object>} files The counts grouped by file.
 * @property {Array<SummaryTest>} tests The individual test results.
 */

/**
 * @typedef {object} LoadedSummary The result of loading a report summary.
 * @property {TestSummary|null} summary The summary, or null when none could be read.
 * @property {'summary'|'index'|'none'} source Where the summary came from.
 */

const summaryCache = new Map();

/**
 * @summary Returns whether a project is an infrastructure project.
 * @param {string|null|undefined} projectName The project name.
 * @returns {boolean} Whether the project is setup or teardown.
 */
export function isInfrastructureProject(projectName) {
  return (
    typeof projectName === 'string' &&
    INFRASTRUCTURE_PROJECT_PATTERN.test(projectName)
  );
}

/**
 * @summary Creates empty test counts.
 * @returns {TestCounts} The empty counts.
 */
function emptyCounts() {
  return { total: 0, expected: 0, unexpected: 0, flaky: 0, skipped: 0 };
}

/**
 * @summary Adds a test outcome to the supplied counts.
 * @param {TestCounts} counts The counts to update.
 * @param {string} outcome The test outcome.
 * @returns {void}
 */
function addOutcome(counts, outcome) {
  counts.total++;

  if (outcome === 'expected') {
    counts.expected++;
  } else if (outcome === 'unexpected') {
    counts.unexpected++;
  } else if (outcome === 'flaky') {
    counts.flaky++;
  } else if (outcome === 'skipped') {
    counts.skipped++;
  }
}

/**
 * @summary Flattens Playwright's nested suites into a list of tests.
 * @param {Array<object>} suites The suites to flatten.
 * @returns {Array<SummaryTest>} The flattened tests.
 */
export function flattenTests(suites) {
  const tests = [];

  for (const suite of suites ?? []) {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        const annotations = test.annotations ?? [];
        const testIdAnnotation = annotations.find(
          annotation => annotation.type === 'Test Id'
        );
        const results = test.results ?? [];
        const lastResult = results.at(-1);
        const file = spec.file ?? suite.file ?? null;
        const projectName = test.projectName ?? null;
        const baseKey = testIdAnnotation?.description
          ? `test-${testIdAnnotation.description}`
          : `${file ?? 'unknown'}:${spec.line ?? 0}:${spec.title}`;

        tests.push({
          key: `${baseKey}@${projectName ?? 'unknown'}`,
          testId: testIdAnnotation?.description ?? spec.id ?? null,
          title: spec.title,
          file,
          line: spec.line ?? null,
          project: projectName,
          outcome: test.status ?? 'unknown',
          durationMs:
            typeof lastResult?.duration === 'number'
              ? Math.round(lastResult.duration)
              : 0,
          retries: Math.max(0, results.length - 1),
          tags: spec.tags ?? [],
        });
      }
    }

    tests.push(...flattenTests(suite.suites));
  }

  return tests;
}

/**
 * @summary Computes counts for a list of tests.
 * @param {Array<SummaryTest>} tests The tests to summarize.
 * @returns {TestCounts} The counts for the tests.
 */
export function countTests(tests) {
  const counts = emptyCounts();

  for (const test of tests) {
    addOutcome(counts, test.outcome);
  }

  return counts;
}

/**
 * @summary Groups tests into counts keyed by the supplied property.
 * @param {Array<SummaryTest>} tests The tests to group.
 * @param {(test: SummaryTest) => string|null} selector The grouping selector.
 * @returns {{[key: string]: TestCounts}} The counts keyed by the selected property.
 */
function groupCounts(tests, selector) {
  const groups = {};

  for (const test of tests) {
    const key = selector(test);

    if (!key) {
      continue;
    }

    groups[key] ??= emptyCounts();
    addOutcome(groups[key], test.outcome);
  }

  return groups;
}

/**
 * @summary Flattens Playwright's HTML report model into a list of tests.
 *
 * Setup and teardown projects are skipped because Playwright duplicates them
 * into every file that depends on them and the app excludes them by default.
 * @param {Array<object>} files The report files.
 * @returns {Array<SummaryTest>} The flattened tests.
 */
export function flattenHtmlReportTests(files) {
  const tests = [];

  for (const file of files ?? []) {
    for (const test of file.tests ?? []) {
      const projectName = test.projectName ?? null;

      if (isInfrastructureProject(projectName)) {
        continue;
      }

      const annotations = test.annotations ?? [];
      const testIdAnnotation = annotations.find(
        annotation => annotation.type === 'Test Id'
      );
      const results = test.results ?? [];
      const location = test.location ?? {};
      const filePath = location.file ?? file.fileName ?? null;
      const baseKey = testIdAnnotation?.description
        ? `test-${testIdAnnotation.description}`
        : `${filePath ?? 'unknown'}:${location.line ?? 0}:${test.title}`;

      tests.push({
        key: `${baseKey}@${projectName ?? 'unknown'}`,
        testId: testIdAnnotation?.description ?? test.testId ?? null,
        title: test.title,
        file: filePath,
        line: location.line ?? null,
        project: projectName,
        outcome: test.outcome ?? 'unknown',
        durationMs:
          typeof test.duration === 'number' ? Math.round(test.duration) : 0,
        retries: Math.max(0, results.length - 1),
        tags: test.tags ?? [],
      });
    }
  }

  return tests;
}

/**
 * @summary Parses the report start time into epoch milliseconds.
 * @param {string|number|undefined} startTime The start time.
 * @returns {number|null} The epoch milliseconds, or null when unavailable.
 */
function parseStartTime(startTime) {
  if (typeof startTime === 'number' && Number.isFinite(startTime)) {
    return startTime;
  }

  if (typeof startTime !== 'string' || startTime === '') {
    return null;
  }

  const parsed = Date.parse(startTime);

  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * @summary Rounds a duration to the nearest millisecond.
 * @param {number|undefined} duration The duration in milliseconds.
 * @returns {number} The rounded duration.
 */
function roundDuration(duration) {
  return typeof duration === 'number' && Number.isFinite(duration)
    ? Math.round(duration)
    : 0;
}

/**
 * @summary Builds the compact test summary from a Playwright JSON report.
 * @param {object} report The Playwright JSON report.
 * @param {object} metadata The run metadata.
 * @param {string} generatedAt The ISO timestamp to record.
 * @returns {TestSummary} The compact test summary.
 */
export function summarizePlaywrightReport(
  report,
  metadata,
  generatedAt = new Date().toISOString()
) {
  const rawTests = Array.isArray(report.suites)
    ? flattenTests(report.suites)
    : flattenHtmlReportTests(report.files);

  const tests = rawTests.sort((left, right) => {
    return (
      String(left.file).localeCompare(String(right.file)) ||
      String(left.project).localeCompare(String(right.project)) ||
      String(left.title).localeCompare(String(right.title))
    );
  });

  const projects = groupCounts(tests, test => test.project);
  const files = groupCounts(tests, test => test.file);

  return {
    schemaVersion: TEST_SUMMARY_SCHEMA_VERSION,
    generatedAt,
    metadata,
    startTime: parseStartTime(report.startTime ?? report.stats?.startTime),
    durationMs: roundDuration(report.stats?.duration ?? report.duration),
    stats: countTests(tests),
    projects,
    files: Object.entries(files)
      .map(([file, counts]) => ({ file, ...counts }))
      .sort((left, right) => left.file.localeCompare(right.file)),
    tests,
  };
}

/**
 * @summary Extracts the base64 zip payload from a Playwright HTML report.
 *
 * Newer reports embed the payload in a template. Older reports assign it to
 * `window.playwrightReportBase64`, so both formats are supported.
 * @param {string} html The Playwright HTML report.
 * @returns {string|null} The base64 payload, or null when it cannot be found.
 */
function extractEmbeddedReportContent(html) {
  const templateIndex = html.indexOf(REPORT_TEMPLATE_MARKER);

  if (templateIndex !== -1) {
    const contentStart = html.indexOf('>', templateIndex);
    const contentEnd = html.indexOf('</template>', contentStart);

    if (contentStart === -1 || contentEnd === -1) {
      return null;
    }

    const content = html.slice(contentStart + 1, contentEnd);
    const dataIndex = content.indexOf(BASE64_DATA_PREFIX);

    return dataIndex === -1
      ? null
      : content.slice(dataIndex + BASE64_DATA_PREFIX.length).trim();
  }

  const assignmentIndex = html.indexOf(LEGACY_REPORT_ASSIGNMENT);
  const markerIndex =
    assignmentIndex === -1
      ? html.lastIndexOf(REPORT_BASE64_MARKER)
      : assignmentIndex;

  if (markerIndex === -1) {
    return null;
  }

  const dataIndex = html.indexOf(BASE64_DATA_PREFIX, markerIndex);

  if (dataIndex === -1) {
    return null;
  }

  const contentStart = dataIndex + BASE64_DATA_PREFIX.length;
  let contentEnd = contentStart;

  while (contentEnd < html.length && /[A-Za-z0-9+/=]/.test(html[contentEnd])) {
    contentEnd++;
  }

  return contentEnd === contentStart
    ? null
    : html.slice(contentStart, contentEnd);
}

/**
 * @summary Extracts the embedded Playwright report JSON from an HTML report.
 * @param {string} html The Playwright HTML report.
 * @returns {object|null} The embedded report, or null when it cannot be read.
 */
export function readEmbeddedReport(html) {
  try {
    const base64 = extractEmbeddedReportContent(html);

    if (base64 === null) {
      return null;
    }

    const buffer = Buffer.from(base64, 'base64');
    const bytes = new Uint8Array(buffer);

    // Recent Playwright versions embed the report as a zip with one JSON file
    // per test file plus an aggregate report.json. Only decompress what we need.
    let entries = unzipSync(bytes, {
      filter: file => file.name.toLowerCase() === 'report.json',
    });
    let jsonBytes = entries['report.json'];

    if (jsonBytes === undefined) {
      entries = unzipSync(bytes, {
        filter: file => file.name.toLowerCase().endsWith('.json'),
      });

      const jsonEntry = Object.entries(entries).sort(
        (left, right) => right[1].length - left[1].length
      )[0];

      jsonBytes = jsonEntry?.[1];
    }

    if (jsonBytes === undefined) {
      return null;
    }

    if (jsonBytes.length > MAX_EMBEDDED_REPORT_BYTES) {
      return null;
    }

    const decoded = new TextDecoder().decode(jsonBytes);
    const report = JSON.parse(decoded);

    if (
      Array.isArray(report.suites) === false &&
      Array.isArray(report.files) === false
    ) {
      return null;
    }

    if (typeof report.stats !== 'object') {
      return null;
    }

    return report;
  } catch {
    return null;
  }
}

/**
 * @summary Validates the shape of a stored test summary.
 * @param {object} summary The parsed summary.
 * @returns {boolean} Whether the summary can be used.
 */
function isValidSummary(summary) {
  return (
    summary !== null &&
    typeof summary === 'object' &&
    Array.isArray(summary.tests) &&
    summary.stats !== null &&
    typeof summary.stats === 'object' &&
    summary.stats.total !== undefined
  );
}

/**
 * @summary Reads a stored test-summary.json file.
 * @param {string} summaryPath The path to the summary file.
 * @param {number} size The file size in bytes.
 * @returns {Promise<TestSummary|null>} The summary, or null when unreadable.
 */
async function readStoredSummary(summaryPath, size) {
  if (size > MAX_SUMMARY_BYTES) {
    return null;
  }

  try {
    const raw = await fs.promises.readFile(summaryPath, 'utf8');
    const summary = JSON.parse(raw);

    return isValidSummary(summary) ? summary : null;
  } catch {
    return null;
  }
}

/**
 * @summary Builds a summary by parsing the embedded report in an HTML report.
 * @param {string} indexPath The path to the report's index.html.
 * @param {number} size The file size in bytes.
 * @param {object} report The report discovery record.
 * @param {Date} modifiedAt The time the index was last modified.
 * @returns {Promise<TestSummary|null>} The summary, or null when unreadable.
 */
async function readFallbackSummary(indexPath, size, report, modifiedAt) {
  if (size > MAX_INDEX_BYTES) {
    return null;
  }

  try {
    const html = await fs.promises.readFile(indexPath, 'utf8');
    const embedded = readEmbeddedReport(html);

    if (embedded === null) {
      return null;
    }

    const ci = embedded.metadata?.ci ?? {};

    return summarizePlaywrightReport(
      embedded,
      {
        environment:
          embedded.metadata?.environment ?? report.environment ?? null,
        workflow: report.workflow ?? null,
        runNumber: report.number ?? null,
        runAttempt: report.attempt ?? null,
        commitHash: ci.commitHash ?? null,
        buildHref: ci.buildHref ?? null,
      },
      modifiedAt.toISOString()
    );
  } catch {
    return null;
  }
}

/**
 * @summary Gets the cached load result when the file stats still match.
 * @param {string} cacheKey The cache key.
 * @returns {LoadedSummary|undefined} The cached result, when present.
 */
function readCache(cacheKey) {
  const cached = summaryCache.get(cacheKey);

  if (cached !== undefined) {
    // Refresh insertion order so the least recently used entry falls out first.
    summaryCache.delete(cacheKey);
    summaryCache.set(cacheKey, cached);
  }

  return cached;
}

/**
 * @summary Stores a load result in the bounded cache.
 * @param {string} cacheKey The cache key.
 * @param {LoadedSummary} result The result to cache.
 * @returns {void}
 */
function writeCache(cacheKey, result) {
  summaryCache.delete(cacheKey);
  summaryCache.set(cacheKey, result);

  while (summaryCache.size > CACHE_LIMIT) {
    const oldestKey = summaryCache.keys().next().value;
    summaryCache.delete(oldestKey);
  }
}

/**
 * @summary Reads file stats without throwing.
 * @param {string} filePath The path to stat.
 * @returns {Promise<fs.Stats|null>} The stats, or null when the file is unavailable.
 */
async function statFile(filePath) {
  try {
    return await fs.promises.stat(filePath);
  } catch {
    return null;
  }
}

/**
 * @summary Loads the compact summary for a discovered report.
 * @param {object} report The report discovery record.
 * @returns {Promise<LoadedSummary>} The summary and where it came from.
 */
export async function loadSummaryForReport(report) {
  const reportDir = path.join(process.cwd(), 'reports', report.path);
  const summaryPath = path.join(reportDir, TEST_SUMMARY_FILE);
  const indexPath = path.join(reportDir, REPORT_INDEX_FILE);

  const [summaryStat, indexStat] = await Promise.all([
    statFile(summaryPath),
    statFile(indexPath),
  ]);

  if (summaryStat === null && indexStat === null) {
    return { summary: null, source: 'none' };
  }

  const cacheKey = [
    reportDir,
    summaryStat?.mtimeMs ?? 0,
    summaryStat?.size ?? 0,
    indexStat?.mtimeMs ?? 0,
    indexStat?.size ?? 0,
  ].join('|');

  const cached = readCache(cacheKey);

  if (cached !== undefined) {
    return cached;
  }

  let result = { summary: null, source: 'none' };

  if (summaryStat !== null) {
    const summary = await readStoredSummary(summaryPath, summaryStat.size);

    if (summary !== null) {
      result = { summary, source: 'summary' };
    }
  }

  if (result.summary === null && indexStat !== null) {
    const summary = await readFallbackSummary(
      indexPath,
      indexStat.size,
      report,
      indexStat.mtime
    );

    if (summary !== null) {
      result = { summary, source: 'index' };
    }
  }

  writeCache(cacheKey, result);

  return result;
}

/**
 * @summary Clears the in-memory summary cache. Intended for tests.
 * @returns {void}
 */
export function clearSummaryCache() {
  summaryCache.clear();
}
