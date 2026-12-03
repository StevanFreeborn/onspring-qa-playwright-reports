import {
  isInfrastructureProject,
  loadSummaryForReport,
} from './testSummary.js';

const LOAD_CONCURRENCY = 4;
const INFRASTRUCTURE_EXCLUDED_MESSAGE =
  'Setup and teardown projects are excluded from the default totals.';
const OUTCOME_TO_COLUMN = {
  expected: 'passed',
  unexpected: 'failed',
  flaky: 'flaky',
  skipped: 'skipped',
};
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * @typedef {object} TrendFilters
 * @property {string} environment The environment to include, or "all".
 * @property {string} workflow The workflow to include, or "all".
 * @property {string} project The project to include, or "all".
 * @property {string} start The inclusive start date in YYYY-MM-DD form, or "".
 * @property {string} end The inclusive end date in YYYY-MM-DD form, or "".
 * @property {boolean} includePR Whether pull request runs should be included.
 */

/**
 * @typedef {object} TrendRun A single run in the trend series.
 * @property {number} date The publish time in epoch milliseconds.
 * @property {string} dateIso The publish time as an ISO string.
 * @property {string|null} environment The environment the run targeted.
 * @property {string|null} workflow The workflow that produced the run.
 * @property {string|null} runNumber The workflow run number.
 * @property {string|null} runAttempt The workflow run attempt.
 * @property {string|null} pr The pull request identifier, when applicable.
 * @property {string} status The run status.
 * @property {string} path The report directory name.
 * @property {string} source Where the summary came from.
 * @property {object} counts The outcome counts for the filtered project.
 * @property {number|null} passRate The pass rate percentage, or null when not applicable.
 * @property {number|null} durationMs The run duration in milliseconds.
 * @property {number|null} durationMinutes The run duration in minutes.
 */

/**
 * @typedef {object} TrendTest A test aggregated across runs.
 * @property {string} key The stable test identity.
 * @property {string} title The test title.
 * @property {string|null} file The file the test lives in.
 * @property {string|null} fileLabel The file path without leading relative segments.
 * @property {string|null} project The project that ran the test.
 * @property {number} runs The number of runs the test appeared in.
 * @property {number} passed The number of expected passes.
 * @property {number} failed The number of unexpected failures.
 * @property {number} flaky The number of flaky results.
 * @property {number} skipped The number of skipped results.
 * @property {number|null} passRate The pass rate percentage, or null when not applicable.
 * @property {string|null} lastOutcome The latest raw outcome.
 * @property {number} lastDate The publish time of the latest appearance.
 * @property {string|null} lastRunPath The report directory of the latest appearance.
 * @property {number} consecutiveFailures The trailing run of unexpected failures.
 * @property {number} averageDurationMs The average duration in milliseconds.
 */

/**
 * @summary Normalizes an arbitrary query value into a filter value.
 * @param {unknown} value The raw value.
 * @returns {string} The trimmed string, or "all" when empty.
 */
function normalizeFilter(value) {
  return typeof value === 'string' && value.trim() !== ''
    ? value.trim()
    : 'all';
}

/**
 * @summary Parses a YYYY-MM-DD query value into a day boundary.
 * @param {unknown} value The raw value.
 * @param {'start'|'end'} boundary Which end of the day to use.
 * @returns {number|null} The epoch milliseconds, or null when invalid.
 */
function parseDateBoundary(value, boundary) {
  if (typeof value !== 'string' || DATE_PATTERN.test(value) === false) {
    return null;
  }

  const suffix = boundary === 'start' ? 'T00:00:00.000' : 'T23:59:59.999';
  const parsed = new Date(`${value}${suffix}`).getTime();

  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * @summary Parses the raw query values into trend filters.
 * @param {object} query The Express query object.
 * @returns {TrendFilters} The normalized filters.
 */
export function parseTrendFilters(query = {}) {
  return {
    environment: normalizeFilter(query.environment),
    workflow: normalizeFilter(query.workflow),
    project: normalizeFilter(query.project),
    start:
      typeof query.start === 'string' && DATE_PATTERN.test(query.start)
        ? query.start
        : '',
    end:
      typeof query.end === 'string' && DATE_PATTERN.test(query.end)
        ? query.end
        : '',
    includePR: query.includePR === 'true' || query.includePR === 'on',
  };
}

/**
 * @summary Returns the unique non-empty values in sorted order.
 * @param {Array<string|null>} values The values to filter.
 * @returns {Array<string>} The unique sorted values.
 */
function uniqueSorted(values) {
  return [...new Set(values.filter(Boolean))].sort();
}

/**
 * @summary Runs an async mapper over items with a bounded concurrency.
 * @param {Array<object>} items The items to map.
 * @param {number} limit The maximum number of in-flight mappings.
 * @param {(item: object) => Promise<object>} mapper The mapper.
 * @returns {Promise<Array<object>>} The mapped results.
 */
async function mapWithConcurrency(items, limit, mapper) {
  const results = new Array(items.length);
  let cursor = 0;

  /**
   * @summary Claims and processes the next available item.
   * @returns {Promise<void>} A promise that settles when no items remain.
   */
  async function worker() {
    while (cursor < items.length) {
      const index = cursor++;

      results[index] = await mapper(items[index]);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker())
  );

  return results;
}

/**
 * @summary Creates empty outcome counts.
 * @returns {object} The empty counts.
 */
function emptyCounts() {
  return { total: 0, expected: 0, unexpected: 0, flaky: 0, skipped: 0 };
}

/**
 * @summary Adds a raw outcome to the supplied counts.
 * @param {object} counts The counts to update.
 * @param {string} outcome The raw Playwright outcome.
 * @returns {void}
 */
function addOutcome(counts, outcome) {
  counts.total++;

  if (Object.hasOwn(OUTCOME_TO_COLUMN, outcome)) {
    counts[outcome]++;
  }
}

/**
 * @summary Calculates a pass rate that excludes skipped tests.
 * @param {object} counts The outcome counts.
 * @returns {number|null} The pass rate percentage, or null when undefined.
 */
export function calculatePassRate(counts) {
  const denominator = counts.expected + counts.unexpected + counts.flaky;

  if (denominator === 0) {
    return null;
  }

  return Math.round((counts.expected / denominator) * 1000) / 10;
}

/**
 * @summary Calculates the duration of a run in minutes.
 * @param {number|null} durationMs The duration in milliseconds.
 * @returns {number|null} The duration in minutes, or null when unavailable.
 */
function durationInMinutes(durationMs) {
  return typeof durationMs === 'number' && Number.isFinite(durationMs)
    ? Math.round((durationMs / 60000) * 10) / 10
    : null;
}

/**
 * @summary Cleans a report-relative file path for display.
 * @param {string|null} file The raw file path.
 * @returns {string|null} The cleaned path.
 */
function toFileLabel(file) {
  return typeof file === 'string' ? file.replace(/^(\.\.[/\\])+/, '') : null;
}

/**
 * @summary Selects the tests relevant to the current filters.
 * @param {Array<object>} tests The tests in a summary.
 * @param {TrendFilters} filters The active filters.
 * @returns {Array<object>} The tests to aggregate.
 */
function selectTests(tests, filters) {
  const usable = tests.filter(test => test && typeof test.key === 'string');

  if (filters.project !== 'all') {
    return usable.filter(test => test.project === filters.project);
  }

  return usable.filter(test => !isInfrastructureProject(test.project));
}

/**
 * @summary Adds a single test result to the aggregate map.
 * @param {Map<string, TrendTest>} aggregates The aggregate map.
 * @param {object} test The test result.
 * @param {TrendRun} run The run the test belongs to.
 * @returns {void}
 */
function addTestToAggregates(aggregates, test, run) {
  const column = OUTCOME_TO_COLUMN[test.outcome] ?? 'failed';
  let aggregate = aggregates.get(test.key);

  if (aggregate === undefined) {
    aggregate = {
      key: test.key,
      title: test.title ?? 'Untitled test',
      file: test.file ?? null,
      fileLabel: toFileLabel(test.file),
      project: test.project ?? null,
      runs: 0,
      passed: 0,
      failed: 0,
      flaky: 0,
      skipped: 0,
      passRate: null,
      lastOutcome: null,
      lastDate: 0,
      lastRunPath: null,
      consecutiveFailures: 0,
      averageDurationMs: 0,
      totalDurationMs: 0,
    };

    aggregates.set(test.key, aggregate);
  }

  aggregate.runs++;
  aggregate[column]++;
  aggregate.totalDurationMs +=
    typeof test.durationMs === 'number' && Number.isFinite(test.durationMs)
      ? test.durationMs
      : 0;

  if (run.date >= aggregate.lastDate) {
    aggregate.lastDate = run.date;
    aggregate.lastOutcome = test.outcome ?? null;
    aggregate.lastRunPath = run.path;
  }

  aggregate.consecutiveFailures =
    test.outcome === 'unexpected' ? aggregate.consecutiveFailures + 1 : 0;
}

/**
 * @summary Converts the aggregate map into display rows sorted worst first.
 * @param {Map<string, TrendTest>} aggregates The aggregate map.
 * @returns {Array<TrendTest>} The sorted test rows.
 */
function toTestRows(aggregates) {
  const rows = [...aggregates.values()].map(aggregate => {
    const counts = {
      expected: aggregate.passed,
      unexpected: aggregate.failed,
      flaky: aggregate.flaky,
      skipped: aggregate.skipped,
    };

    return {
      ...aggregate,
      passRate: calculatePassRate(counts),
      averageDurationMs:
        aggregate.runs === 0
          ? 0
          : Math.round(aggregate.totalDurationMs / aggregate.runs),
      totalDurationMs: undefined,
    };
  });

  return rows.sort((left, right) => {
    return (
      right.consecutiveFailures - left.consecutiveFailures ||
      (left.passRate ?? 101) - (right.passRate ?? 101) ||
      left.title.localeCompare(right.title)
    );
  });
}

/**
 * @summary Builds the trends view model from the discovered reports.
 * @param {Array<object>} reports The discovered reports.
 * @param {TrendFilters} [filters] The active filters.
 * @returns {Promise<object>} The trends view model.
 */
export async function getTrends(reports, filters = parseTrendFilters()) {
  const startBoundary = parseDateBoundary(filters.start, 'start');
  const endBoundary = parseDateBoundary(filters.end, 'end');

  const selectedReports = reports
    .filter(report => Number.isFinite(report.date))
    .filter(report => filters.includePR || !report.pr)
    .filter(
      report =>
        filters.environment === 'all' ||
        report.environment === filters.environment
    )
    .filter(
      report =>
        filters.workflow === 'all' || report.workflow === filters.workflow
    )
    .filter(report => startBoundary === null || report.date >= startBoundary)
    .filter(report => endBoundary === null || report.date <= endBoundary)
    .sort((left, right) => left.date - right.date);

  const loaded = await mapWithConcurrency(
    selectedReports,
    LOAD_CONCURRENCY,
    loadSummaryForReport
  );

  const runs = [];
  const aggregates = new Map();
  const projects = new Set();
  let unavailableCount = 0;

  selectedReports.forEach((report, index) => {
    const { summary, source } = loaded[index];

    if (summary === null) {
      unavailableCount++;
      return;
    }

    for (const test of summary.tests) {
      if (
        test &&
        typeof test.project === 'string' &&
        !isInfrastructureProject(test.project)
      ) {
        projects.add(test.project);
      }
    }

    const tests = selectTests(summary.tests, filters);

    if (filters.project !== 'all' && tests.length === 0) {
      return;
    }

    const counts = emptyCounts();

    for (const test of tests) {
      addOutcome(counts, test.outcome);
    }

    const durationMs =
      typeof summary.durationMs === 'number' ? summary.durationMs : null;
    const run = {
      date: report.date,
      dateIso: new Date(report.date).toISOString(),
      environment: summary.metadata?.environment ?? report.environment ?? null,
      workflow: summary.metadata?.workflow ?? report.workflow ?? null,
      runNumber: summary.metadata?.runNumber ?? report.number ?? null,
      runAttempt: summary.metadata?.runAttempt ?? report.attempt ?? null,
      pr: report.pr ?? null,
      status: report.status,
      path: report.path,
      source,
      counts,
      passRate: calculatePassRate(counts),
      durationMs,
      durationMinutes: durationInMinutes(durationMs),
    };

    runs.push(run);

    for (const test of tests) {
      addTestToAggregates(aggregates, test, run);
    }
  });

  const testRows = toTestRows(aggregates);
  const latestRun = runs.at(-1) ?? null;
  const previousRun = runs.at(-2) ?? null;
  const overallCounts = emptyCounts();

  for (const run of runs) {
    overallCounts.total += run.counts.total;
    overallCounts.expected += run.counts.expected;
    overallCounts.unexpected += run.counts.unexpected;
    overallCounts.flaky += run.counts.flaky;
    overallCounts.skipped += run.counts.skipped;
  }

  return {
    filters,
    options: {
      environments: uniqueSorted(reports.map(report => report.environment)),
      workflows: uniqueSorted(reports.map(report => report.workflow)),
      projects: uniqueSorted([...projects]),
    },
    runs,
    testRows,
    unavailableCount,
    excludedProjectsNote: INFRASTRUCTURE_EXCLUDED_MESSAGE,
    metrics: {
      runCount: runs.length,
      uniqueTests: testRows.length,
      failingTests: testRows.filter(row => row.consecutiveFailures > 0).length,
      flakyTests: testRows.filter(row => row.flaky > 0).length,
      latestRun,
      previousRun,
      latestPassRate: latestRun?.passRate ?? null,
      passRateDelta:
        latestRun?.passRate !== null &&
        latestRun?.passRate !== undefined &&
        previousRun?.passRate !== null &&
        previousRun?.passRate !== undefined
          ? Math.round((latestRun.passRate - previousRun.passRate) * 10) / 10
          : null,
      overallPassRate: calculatePassRate(overallCounts),
      overallCounts,
    },
  };
}

/**
 * @summary The trends service.
 */
export const trendsService = {
  /**
   * @summary Builds the trends view model.
   * @param {Array<object>} reports The discovered reports.
   * @param {TrendFilters} [filters] The active filters.
   * @returns {Promise<object>} The trends view model.
   */
  getTrends,
};
