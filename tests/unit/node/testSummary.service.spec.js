import fs from 'fs';
import os from 'os';
import path from 'path';
import { strToU8, zipSync } from 'fflate';
import { jest } from '@jest/globals';
import {
  TEST_SUMMARY_FILE,
  clearSummaryCache,
  flattenHtmlReportTests,
  isInfrastructureProject,
  loadSummaryForReport,
  readEmbeddedReport,
  summarizePlaywrightReport,
} from '../../../services/testSummary.js';

/**
 * @summary Encodes a report into a Playwright-style HTML report.
 * @param {object} report The report to embed.
 * @returns {string} The HTML report.
 */
function createHtmlReport(report) {
  const zipped = zipSync({ 'report.json': strToU8(JSON.stringify(report)) });
  const base64 = Buffer.from(zipped).toString('base64');

  return [
    '<!DOCTYPE html><html><head></head><body><div id="root"></div></body></html>',
    `<script>document.getElementById("playwrightReportBase64")?.remove();</script>`,
    `<template id="playwrightReportBase64">data:application/zip;base64,${base64}</template>`,
  ].join('');
}

/**
 * @summary Encodes a report in the older Playwright inline assignment format.
 * @param {object} report The report to embed.
 * @returns {string} The HTML report.
 */
function createLegacyHtmlReport(report) {
  const zipped = zipSync({ 'report.json': strToU8(JSON.stringify(report)) });
  const base64 = Buffer.from(zipped).toString('base64');

  return [
    '<!DOCTYPE html><html><head></head><body><div id="root"></div></body></html>',
    `<script>window.playwrightReportBase64 = 'data:application/zip;base64,${base64}';</script>`,
  ].join('');
}

/**
 * @summary Builds an HTML report model.
 * @param {Array<object>} tests The tests to include.
 * @returns {object} The report model.
 */
function createHtmlReportModel(tests) {
  return {
    metadata: {
      environment: 'ALPHA',
      ci: {
        commitHash: 'abc123',
        buildHref: 'https://example.com/run/1',
      },
    },
    startTime: 1700000000000,
    duration: 61000,
    stats: { total: tests.length },
    files: [
      {
        fileId: 'file-1',
        fileName: 'tests/example.spec.ts',
        tests,
      },
    ],
  };
}

/**
 * @summary Builds an HTML report test entry.
 * @param {object} params The test params.
 * @param {string} params.title The test title.
 * @param {string} params.project The project name.
 * @param {string} params.outcome The test outcome.
 * @param {string} [params.testId] The Test Id annotation.
 * @returns {object} The test entry.
 */
function createHtmlTest({ title, project, outcome, testId = 'Test-1' }) {
  return {
    testId: 'spec-id',
    title,
    projectName: project,
    location: { file: 'tests/example.spec.ts', line: 10, column: 1 },
    duration: 1500,
    annotations: [{ type: 'Test Id', description: testId }],
    tags: ['@smoke'],
    outcome,
    results: [{ status: outcome }, { status: outcome }],
  };
}

/**
 * @summary Creates a report discovery record.
 * @param {string} name The report directory name.
 * @returns {object} The discovery record.
 */
function createReportRecord(name) {
  const [date, environment, , workflow, number, attempt, pr] = name.split('-');

  return {
    date: parseInt(date, 10),
    environment,
    workflow,
    number,
    attempt,
    pr,
    status: 'success',
    path: name,
    hasPerformanceReport: false,
    performance: null,
  };
}

describe('testSummary service', () => {
  let tempDir;
  let reportsDir;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trends-summary-'));
    reportsDir = path.join(tempDir, 'reports');
    fs.mkdirSync(reportsDir, { recursive: true });
    jest.spyOn(process, 'cwd').mockReturnValue(tempDir);
    clearSummaryCache();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    clearSummaryCache();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  describe('isInfrastructureProject', () => {
    test.each([
      'setup',
      'teardown',
      'api-setup',
      'api-teardown',
      'worker-teardown',
    ])('it should treat %s as infrastructure', project => {
      expect(isInfrastructureProject(project)).toBe(true);
    });

    test.each(['chrome', 'edge', 'api', 'setupTests', null, undefined])(
      'it should not treat %s as infrastructure',
      project => {
        expect(isInfrastructureProject(project)).toBe(false);
      }
    );
  });

  describe('flattenHtmlReportTests', () => {
    test('it should flatten tests and skip infrastructure projects', () => {
      const tests = flattenHtmlReportTests([
        {
          fileName: 'tests/example.spec.ts',
          tests: [
            createHtmlTest({
              title: 'runs a test',
              project: 'chrome',
              outcome: 'expected',
            }),
            createHtmlTest({
              title: 'logs in',
              project: 'setup',
              outcome: 'expected',
            }),
          ],
        },
      ]);

      expect(tests).toEqual([
        {
          key: 'test-Test-1@chrome',
          testId: 'Test-1',
          title: 'runs a test',
          file: 'tests/example.spec.ts',
          line: 10,
          project: 'chrome',
          outcome: 'expected',
          durationMs: 1500,
          retries: 1,
          tags: ['@smoke'],
        },
      ]);
    });

    test('it should fall back to the location when there is no Test Id', () => {
      const test = createHtmlTest({
        title: 'runs a test',
        project: 'edge',
        outcome: 'flaky',
      });
      test.annotations = [];

      const [flattened] = flattenHtmlReportTests([
        { fileName: 'tests/example.spec.ts', tests: [test] },
      ]);

      expect(flattened.key).toBe('tests/example.spec.ts:10:runs a test@edge');
      expect(flattened.testId).toBe('spec-id');
    });
  });

  describe('summarizePlaywrightReport', () => {
    test('it should summarize a JSON reporter report', () => {
      const report = {
        stats: {
          startTime: '2026-01-01T00:00:00.000Z',
          duration: 1234.6,
        },
        suites: [
          {
            title: '',
            file: 'tests/example.spec.ts',
            specs: [
              {
                id: 'spec-id',
                title: 'runs a test',
                file: 'tests/example.spec.ts',
                line: 5,
                tags: ['@smoke'],
                tests: [
                  {
                    projectName: 'chrome',
                    status: 'expected',
                    annotations: [{ type: 'Test Id', description: 'Test-1' }],
                    results: [{ duration: 10.4 }, { duration: 12.6 }],
                  },
                ],
              },
            ],
            suites: [],
          },
          {
            title: '',
            file: '../setups/auth.setup.ts',
            specs: [
              {
                id: 'setup-spec',
                title: 'logs in',
                file: '../setups/auth.setup.ts',
                line: 8,
                tests: [
                  {
                    projectName: 'setup',
                    status: 'expected',
                    results: [{ duration: 100 }],
                  },
                ],
              },
            ],
          },
        ],
      };

      const summary = summarizePlaywrightReport(
        report,
        { environment: 'ALPHA' },
        '2026-01-02T00:00:00.000Z'
      );

      expect(summary.schemaVersion).toBe(1);
      expect(summary.generatedAt).toBe('2026-01-02T00:00:00.000Z');
      expect(summary.startTime).toBe(Date.parse('2026-01-01T00:00:00.000Z'));
      expect(summary.durationMs).toBe(1235);
      expect(summary.stats).toEqual({
        total: 2,
        expected: 2,
        unexpected: 0,
        flaky: 0,
        skipped: 0,
      });
      expect(summary.projects).toEqual({
        chrome: {
          total: 1,
          expected: 1,
          unexpected: 0,
          flaky: 0,
          skipped: 0,
        },
        setup: {
          total: 1,
          expected: 1,
          unexpected: 0,
          flaky: 0,
          skipped: 0,
        },
      });
      const chromeTest = summary.tests.find(
        test => test.key === 'test-Test-1@chrome'
      );

      expect(chromeTest).toMatchObject({
        key: 'test-Test-1@chrome',
        title: 'runs a test',
        outcome: 'expected',
        durationMs: 13,
        retries: 1,
        tags: ['@smoke'],
      });
    });

    test('it should summarize a Playwright HTML report model', () => {
      const report = createHtmlReportModel([
        createHtmlTest({
          title: 'runs a test',
          project: 'chrome',
          outcome: 'unexpected',
        }),
        createHtmlTest({
          title: 'logs in',
          project: 'teardown',
          outcome: 'expected',
        }),
      ]);

      const summary = summarizePlaywrightReport(report, {
        environment: 'ALPHA',
      });

      expect(summary.startTime).toBe(1700000000000);
      expect(summary.durationMs).toBe(61000);
      expect(summary.stats.total).toBe(1);
      expect(summary.stats.unexpected).toBe(1);
      expect(summary.tests).toHaveLength(1);
      expect(summary.tests[0].project).toBe('chrome');
    });
  });

  describe('readEmbeddedReport', () => {
    test('it should read the report from the embedded zip', () => {
      const report = createHtmlReportModel([
        createHtmlTest({
          title: 'runs a test',
          project: 'chrome',
          outcome: 'expected',
        }),
      ]);
      const embedded = readEmbeddedReport(createHtmlReport(report));

      expect(embedded).toEqual(report);
    });

    test('it should read the report from the legacy inline assignment', () => {
      const report = createHtmlReportModel([
        createHtmlTest({
          title: 'runs a test',
          project: 'chrome',
          outcome: 'expected',
        }),
      ]);
      const embedded = readEmbeddedReport(createLegacyHtmlReport(report));

      expect(embedded).toEqual(report);
    });

    test('it should return null when there is no embedded report', () => {
      expect(readEmbeddedReport('<html><body>nope</body></html>')).toBeNull();
    });

    test('it should return null when the embedded report is malformed', () => {
      const html =
        '<template id="playwrightReportBase64">data:application/zip;base64,bm90LWEtemlw</template>';

      expect(readEmbeddedReport(html)).toBeNull();
    });
  });

  describe('loadSummaryForReport', () => {
    test('it should prefer the published summary file', async () => {
      const name = '1700000000000-ALPHA-success-Playwright_Tests-1-1';
      const dir = path.join(reportsDir, name);
      fs.mkdirSync(dir);
      fs.writeFileSync(
        path.join(dir, TEST_SUMMARY_FILE),
        JSON.stringify({
          schemaVersion: 1,
          metadata: { environment: 'ALPHA' },
          stats: { total: 1 },
          tests: [],
        })
      );

      const result = await loadSummaryForReport(createReportRecord(name));

      expect(result.source).toBe('summary');
      expect(result.summary.stats.total).toBe(1);
    });

    test('it should fall back to the embedded report when the summary is missing', async () => {
      const name = '1700000000000-ALPHA-success-Playwright_Tests-1-1';
      const dir = path.join(reportsDir, name);
      fs.mkdirSync(dir);
      fs.writeFileSync(
        path.join(dir, 'index.html'),
        createHtmlReport(
          createHtmlReportModel([
            createHtmlTest({
              title: 'runs a test',
              project: 'chrome',
              outcome: 'expected',
            }),
          ])
        )
      );

      const result = await loadSummaryForReport(createReportRecord(name));

      expect(result.source).toBe('index');
      expect(result.summary.tests).toHaveLength(1);
      expect(result.summary.metadata).toEqual({
        environment: 'ALPHA',
        workflow: 'Playwright_Tests',
        runNumber: '1',
        runAttempt: '1',
        commitHash: 'abc123',
        buildHref: 'https://example.com/run/1',
      });
    });

    test('it should fall back when the summary is malformed', async () => {
      const name = '1700000000000-ALPHA-success-Playwright_Tests-1-1';
      const dir = path.join(reportsDir, name);
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, TEST_SUMMARY_FILE), '{ nope');
      fs.writeFileSync(
        path.join(dir, 'index.html'),
        createHtmlReport(
          createHtmlReportModel([
            createHtmlTest({
              title: 'runs a test',
              project: 'chrome',
              outcome: 'expected',
            }),
          ])
        )
      );

      const result = await loadSummaryForReport(createReportRecord(name));

      expect(result.source).toBe('index');
    });

    test('it should return an empty result when no files exist', async () => {
      const name = '1700000000000-ALPHA-success-Playwright_Tests-1-1';

      const result = await loadSummaryForReport(createReportRecord(name));

      expect(result).toEqual({ summary: null, source: 'none' });
    });

    test('it should cache the summary until the files change', async () => {
      const name = '1700000000000-ALPHA-success-Playwright_Tests-1-1';
      const dir = path.join(reportsDir, name);
      fs.mkdirSync(dir);
      fs.writeFileSync(
        path.join(dir, TEST_SUMMARY_FILE),
        JSON.stringify({
          schemaVersion: 1,
          metadata: {},
          stats: { total: 1 },
          tests: [],
        })
      );

      const report = createReportRecord(name);

      await loadSummaryForReport(report);

      const readSpy = jest.spyOn(fs.promises, 'readFile');

      const cached = await loadSummaryForReport(report);

      expect(cached.source).toBe('summary');
      expect(readSpy).not.toHaveBeenCalled();
    });
  });
});
