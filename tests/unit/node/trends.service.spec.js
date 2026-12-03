import fs from 'fs';
import os from 'os';
import path from 'path';
import { jest } from '@jest/globals';
import {
  calculatePassRate,
  getTrends,
  parseTrendFilters,
} from '../../../services/trends.js';
import { clearSummaryCache } from '../../../services/testSummary.js';

/**
 * @summary Creates a compact test record.
 * @param {string} key The test key.
 * @param {string} outcome The test outcome.
 * @param {string} [project] The project name.
 * @param {string} [title] The test title.
 * @returns {object} The test record.
 */
function createTest(key, outcome, project = 'chrome', title = key) {
  return {
    key: `${key}@${project}`,
    testId: key,
    title,
    file: 'tests/example.spec.ts',
    line: 1,
    project,
    outcome,
    durationMs: 100,
    retries: 0,
    tags: [],
  };
}

/**
 * @summary Counts outcomes the same way the summary generator does.
 * @param {Array<object>} tests The tests to count.
 * @returns {object} The outcome counts.
 */
function countOutcomes(tests) {
  const counts = {
    total: tests.length,
    expected: 0,
    unexpected: 0,
    flaky: 0,
    skipped: 0,
  };

  for (const test of tests) {
    if (
      Object.hasOwn(counts, test.outcome) === true &&
      test.outcome !== 'total'
    ) {
      counts[test.outcome]++;
    }
  }

  return counts;
}

/**
 * @summary Creates a report discovery record from a directory name.
 * @param {string} name The report directory name.
 * @returns {object} The discovery record.
 */
function createReportRecord(name) {
  const [date, environment, status, workflow, number, attempt, pr] =
    name.split('-');

  return {
    date: parseInt(date, 10),
    environment,
    status,
    workflow,
    number,
    attempt,
    pr,
    path: name,
    hasPerformanceReport: false,
    performance: null,
  };
}

/**
 * @summary Writes a report summary to the temp reports directory.
 * @param {string} reportsDir The temp reports directory.
 * @param {string} name The report directory name.
 * @param {object} params The summary params.
 * @param {Array<object>} params.tests The tests to include.
 * @param {number} [params.durationMs] The run duration.
 * @returns {object} The report discovery record.
 */
function writeRun(reportsDir, name, { tests, durationMs = 60000 }) {
  const [date, environment, , workflow, number, attempt] = name.split('-');
  const dir = path.join(reportsDir, name);

  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'test-summary.json'),
    JSON.stringify({
      schemaVersion: 1,
      generatedAt: new Date(parseInt(date, 10)).toISOString(),
      metadata: {
        environment,
        workflow,
        runNumber: number,
        runAttempt: attempt,
      },
      startTime: parseInt(date, 10),
      durationMs,
      stats: countOutcomes(tests),
      projects: {},
      files: [],
      tests,
    })
  );

  return createReportRecord(name);
}

describe('trends service', () => {
  let tempDir;
  let reports;
  let runsByName;

  beforeAll(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trends-service-'));
    const reportsDir = path.join(tempDir, 'reports');
    fs.mkdirSync(reportsDir, { recursive: true });

    runsByName = {
      first: writeRun(
        reportsDir,
        '1700000001000-ALPHA-success-Playwright_Tests-1-1',
        {
          tests: [
            createTest('Test-1', 'expected'),
            createTest('Test-2', 'expected'),
            createTest('Test-S', 'expected', 'setup'),
          ],
        }
      ),
      pr: writeRun(
        reportsDir,
        '1700086400000-ALPHA-failure-Playwright_Tests-2-1-PR_9',
        {
          tests: [createTest('Test-1', 'flaky')],
        }
      ),
      beta: writeRun(
        reportsDir,
        '1700172800000-BETA-success-Playwright_Tests-3-1',
        {
          tests: [createTest('Test-3', 'expected', 'edge')],
        }
      ),
      failing: writeRun(
        reportsDir,
        '1700259200000-ALPHA-success-Acceptance_Test-4-1',
        {
          tests: [
            createTest('Test-1', 'unexpected'),
            createTest('Test-2', 'unexpected'),
          ],
          durationMs: 120000,
        }
      ),
      missing: createReportRecord(
        '1700345600000-ALPHA-success-Playwright_Tests-5-1'
      ),
    };

    reports = Object.values(runsByName);
    jest.spyOn(process, 'cwd').mockReturnValue(tempDir);
  });

  afterAll(() => {
    jest.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    clearSummaryCache();
  });

  describe('parseTrendFilters', () => {
    test('it should default to all filters with PR runs excluded', () => {
      expect(parseTrendFilters()).toEqual({
        environment: 'all',
        workflow: 'all',
        project: 'all',
        start: '',
        end: '',
        includePR: false,
      });
    });

    test('it should trim values and validate dates', () => {
      expect(
        parseTrendFilters({
          environment: ' ALPHA ',
          workflow: 'Playwright_Tests',
          project: 'chrome',
          start: '2026-01-01',
          end: 'not-a-date',
          includePR: 'true',
        })
      ).toEqual({
        environment: 'ALPHA',
        workflow: 'Playwright_Tests',
        project: 'chrome',
        start: '2026-01-01',
        end: '',
        includePR: true,
      });
    });

    test('it should treat the on value as including PR runs', () => {
      expect(parseTrendFilters({ includePR: 'on' }).includePR).toBe(true);
    });
  });

  describe('calculatePassRate', () => {
    test('it should return the expected pass rate', () => {
      expect(
        calculatePassRate({
          expected: 7,
          unexpected: 2,
          flaky: 1,
          skipped: 5,
        })
      ).toBe(70);
    });

    test('it should return null when no tests were evaluated', () => {
      expect(
        calculatePassRate({
          expected: 0,
          unexpected: 0,
          flaky: 0,
          skipped: 5,
        })
      ).toBeNull();
    });

    test('it should round to one decimal place', () => {
      expect(
        calculatePassRate({
          expected: 2,
          unexpected: 1,
          flaky: 0,
          skipped: 0,
        })
      ).toBe(66.7);
    });
  });

  describe('getTrends', () => {
    test('it should exclude PR runs by default and skip unreadable runs', async () => {
      const trends = await getTrends(reports, parseTrendFilters());

      expect(trends.runs.map(run => run.path)).toEqual([
        runsByName.first.path,
        runsByName.beta.path,
        runsByName.failing.path,
      ]);
      expect(trends.unavailableCount).toBe(1);
      expect(trends.metrics.runCount).toBe(3);
    });

    test('it should include PR runs when requested', async () => {
      const trends = await getTrends(
        reports,
        parseTrendFilters({ includePR: 'true' })
      );

      expect(trends.runs.map(run => run.path)).toEqual([
        runsByName.first.path,
        runsByName.pr.path,
        runsByName.beta.path,
        runsByName.failing.path,
      ]);
      expect(trends.metrics.flakyTests).toBe(1);
    });

    test('it should exclude setup and teardown projects from totals', async () => {
      const trends = await getTrends(reports, parseTrendFilters());
      const first = trends.runs[0];

      expect(first.counts).toEqual({
        total: 2,
        expected: 2,
        unexpected: 0,
        flaky: 0,
        skipped: 0,
      });
      expect(trends.options.projects).toEqual(['chrome', 'edge']);
    });

    test('it should filter by environment', async () => {
      const trends = await getTrends(
        reports,
        parseTrendFilters({ environment: 'ALPHA' })
      );

      expect(trends.runs.map(run => run.runNumber)).toEqual(['1', '4']);
    });

    test('it should filter by workflow', async () => {
      const trends = await getTrends(
        reports,
        parseTrendFilters({ workflow: 'Acceptance_Test' })
      );

      expect(trends.runs.map(run => run.runNumber)).toEqual(['4']);
    });

    test('it should filter by project and skip runs without it', async () => {
      const trends = await getTrends(
        reports,
        parseTrendFilters({ project: 'edge' })
      );

      expect(trends.runs.map(run => run.runNumber)).toEqual(['3']);
      expect(trends.testRows).toHaveLength(1);
      expect(trends.testRows[0].key).toBe('Test-3@edge');
    });

    test('it should filter by start date', async () => {
      const trends = await getTrends(
        reports,
        parseTrendFilters({ start: '2023-11-16' })
      );

      expect(trends.runs.map(run => run.runNumber)).toEqual(['3', '4']);
      expect(trends.filters.includePR).toBe(false);
    });

    test('it should filter by end date', async () => {
      const trends = await getTrends(
        reports,
        parseTrendFilters({ end: '2023-11-14' })
      );

      expect(trends.runs.map(run => run.runNumber)).toEqual(['1']);
    });

    test('it should aggregate outcomes and failing streaks per test', async () => {
      const trends = await getTrends(reports, parseTrendFilters());
      const testOne = trends.testRows.find(row => row.key === 'Test-1@chrome');
      const testTwo = trends.testRows.find(row => row.key === 'Test-2@chrome');

      expect(testOne).toMatchObject({
        runs: 2,
        passed: 1,
        failed: 1,
        flaky: 0,
        passRate: 50,
        lastOutcome: 'unexpected',
        consecutiveFailures: 1,
        lastRunPath: runsByName.failing.path,
      });
      expect(testTwo).toMatchObject({
        runs: 2,
        passRate: 50,
        consecutiveFailures: 1,
      });
    });

    test('it should sort failing tests before passing tests', async () => {
      const trends = await getTrends(reports, parseTrendFilters());

      expect(trends.testRows[0].consecutiveFailures).toBe(1);
      expect(trends.metrics.failingTests).toBe(2);
    });

    test('it should calculate run and overall metrics', async () => {
      const trends = await getTrends(reports, parseTrendFilters());

      expect(trends.metrics.overallPassRate).toBe(60);
      expect(trends.metrics.latestPassRate).toBe(0);
      expect(trends.metrics.latestRun.durationMs).toBe(120000);
      expect(trends.runs.at(-1).durationMinutes).toBe(2);
      expect(trends.metrics.uniqueTests).toBe(3);
    });

    test('it should return empty trends when nothing matches', async () => {
      const trends = await getTrends(
        reports,
        parseTrendFilters({ environment: 'MISSING' })
      );

      expect(trends.runs).toEqual([]);
      expect(trends.testRows).toEqual([]);
      expect(trends.metrics.runCount).toBe(0);
      expect(trends.metrics.overallPassRate).toBeNull();
    });
  });
});
