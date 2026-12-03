import { PrismaClient } from '@prisma/client';
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3';
import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { createApp } from '../../app.js';
import { sessionStore } from '../../auth/session.js';
import { reportsService } from '../../services/reports.js';
import { clearSummaryCache } from '../../services/testSummary.js';
import {
  SETUP_HOOKS_TIMEOUT,
  hashedTestPassword,
  logInAsUser,
  seedTestData,
  testPassword,
  testUser,
} from './utils.js';
import { faker } from '@faker-js/faker';
import { rm } from 'fs/promises';
import { jest } from '@jest/globals';

const SUMMARY_TESTS = [
  {
    key: 'test-trends-pass@chrome',
    testId: 'trends-pass',
    title: 'Trend passing test',
    file: 'trends/passing.spec.ts',
    line: 10,
    project: 'chrome',
    outcome: 'expected',
    durationMs: 1500,
    retries: 0,
    tags: [],
  },
  {
    key: 'test-trends-fail@chrome',
    testId: 'trends-fail',
    title: 'Trend failing test',
    file: 'trends/failing.spec.ts',
    line: 20,
    project: 'chrome',
    outcome: 'unexpected',
    durationMs: 2500,
    retries: 1,
    tags: [],
  },
];

/**
 * @summary Builds a compact summary fixture.
 * @param {Array<object>} tests The tests to include.
 * @param {object} [metadata] The summary metadata.
 * @returns {object} The summary.
 */
function createSummary(tests, metadata = {}) {
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    metadata,
    startTime: Date.now(),
    durationMs: 90000,
    stats: {
      total: tests.length,
      expected: tests.filter(test => test.outcome === 'expected').length,
      unexpected: tests.filter(test => test.outcome === 'unexpected').length,
      flaky: tests.filter(test => test.outcome === 'flaky').length,
      skipped: tests.filter(test => test.outcome === 'skipped').length,
    },
    projects: {},
    files: [],
    tests,
  };
}

/**
 * @summary Creates a discovered report record from its directory name.
 * @param {string} name The report directory name.
 * @returns {object} The report record.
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
 * @summary Writes a report fixture into the reports directory.
 * @param {string} name The report directory name.
 * @param {object|null} summary The summary to write, or null to leave it out.
 * @param {string} [indexHtml] The optional report index HTML.
 * @returns {object} The report record.
 */
function writeReport(name, summary, indexHtml) {
  const dir = path.join(process.cwd(), 'reports', name);

  fs.mkdirSync(dir, { recursive: true });

  if (summary !== null) {
    fs.writeFileSync(
      path.join(dir, 'test-summary.json'),
      JSON.stringify(summary)
    );
  }

  if (indexHtml !== undefined) {
    fs.writeFileSync(path.join(dir, 'index.html'), indexHtml);
  }

  return createReportRecord(name);
}

describe('GET /trends', () => {
  /** @type {import('supertest').SuperTest<import('supertest').Test>} */
  let testApp;
  /** @type {PrismaClient} */
  let prismaClient;
  let sqliteFilePath;
  let reportDirs;
  let reports;
  let getReportsSpy;

  beforeAll(async () => {
    sqliteFilePath = path.join(
      process.cwd(),
      'db',
      `${faker.string.uuid()}-trends-test.db`
    );

    const connectionString = `file:${sqliteFilePath}`;

    execSync(
      `cross-env DATABASE_URL=${connectionString} prisma migrate deploy`
    );
    const adapter = new PrismaBetterSqlite3({ url: connectionString });
    prismaClient = new PrismaClient({ adapter });

    await seedTestData(prismaClient);

    testApp = createApp({ context: prismaClient });

    const timestamp = Date.now();
    const first = writeReport(
      `${timestamp}-TRENDSINT-success-Playwright_Tests-101-1`,
      createSummary(SUMMARY_TESTS, {
        environment: 'TRENDSINT',
        workflow: 'Playwright_Tests',
        runNumber: '101',
        runAttempt: '1',
      })
    );
    const later = writeReport(
      `${timestamp + 86400000}-TRENDSINT-success-Playwright_Tests-102-1`,
      createSummary(
        [
          {
            ...SUMMARY_TESTS[0],
            key: 'test-trends-later@edge',
            testId: 'trends-later',
            title: 'Later trend test',
            project: 'edge',
          },
        ],
        {
          environment: 'TRENDSINT',
          workflow: 'Acceptance_Test',
          runNumber: '102',
          runAttempt: '1',
        }
      )
    );
    const pr = writeReport(
      `${timestamp + 172800000}-TRENDSINT-failure-Playwright_Tests-103-1-PR_42`,
      createSummary(
        [
          {
            ...SUMMARY_TESTS[0],
            key: 'test-trends-pr@chrome',
            testId: 'trends-pr',
            title: 'PR only trend test',
            outcome: 'unexpected',
          },
        ],
        {
          environment: 'TRENDSINT',
          workflow: 'Playwright_Tests',
          runNumber: '103',
          runAttempt: '1',
        }
      )
    );
    const legacyFixture = fs.readFileSync(
      path.join(
        process.cwd(),
        'tests',
        'integration',
        'testReports',
        'index.html'
      ),
      'utf8'
    );
    const legacy = writeReport(
      `${timestamp + 259200000}-LEGACYINT-success-Playwright_Tests-104-1`,
      null,
      legacyFixture
    );

    reports = [first, later, pr, legacy];
    reportDirs = reports.map(report => report.path);
    getReportsSpy = jest
      .spyOn(reportsService, 'getReports')
      .mockReturnValue(reports);
  }, SETUP_HOOKS_TIMEOUT);

  afterAll(async () => {
    getReportsSpy?.mockRestore();
    clearSummaryCache();

    for (const reportDir of reportDirs) {
      fs.rmSync(path.join(process.cwd(), 'reports', reportDir), {
        recursive: true,
        force: true,
      });
    }

    await sessionStore.shutdown();
    await prismaClient.$disconnect();
    await rm(sqliteFilePath);
  }, SETUP_HOOKS_TIMEOUT);

  describe('authentication and authorization', () => {
    let authUserWithNoRole;
    let authTestUserWithUserRole;

    beforeAll(async () => {
      const newUserWithNoRole = {
        email: `new.test+${Date.now()}@test.com`,
        password: testPassword,
      };

      await prismaClient.user.create({
        data: {
          email: newUserWithNoRole.email,
          passwordHash: hashedTestPassword,
        },
      });

      authUserWithNoRole = await logInAsUser({
        app: testApp,
        user: newUserWithNoRole,
      });
      authTestUserWithUserRole = await logInAsUser({
        app: testApp,
        user: testUser,
      });
    });

    test('it should redirect to /login if user is not logged in', async () => {
      const response = await request(testApp).get('/trends');

      expect(response.statusCode).toBe(302);
      expect(response.headers.location).toBe(
        `/login?redirect=${encodeURIComponent('/trends')}`
      );
    });

    test('it should return 403 status code if user is not authorized', async () => {
      const response = await request(testApp)
        .get('/trends')
        .set('Cookie', [authUserWithNoRole.sessionCookie]);

      expect(response.statusCode).toBe(403);
    });

    test('it should render the trends view if user is authorized', async () => {
      const response = await request(testApp)
        .get('/trends')
        .set('Cookie', [authTestUserWithUserRole.sessionCookie]);

      expect(response.statusCode).toBe(200);
      expect(response.text).toContain('Test Trends');
      expect(response.text).toContain('Trend failing test');
      expect(response.text).toContain('Trend passing test');
      expect(response.text).toContain('Latest run at a glance');
      expect(response.text).toContain('Trends over time');
      expect(response.text).toContain('One row per test and project');
      expect(response.text).toContain('Percentage of non-skipped tests');
      expect(response.text).toContain('id="passRateChart"');
      expect(response.text).toContain('id="outcomeChart"');
      expect(response.text).toContain('id="durationChart"');
      expect(response.text).toContain('/js/vendor/chart.umd.js');
      expect(response.text).toContain('/js/trends.js');
      expect(response.text).toContain('href="/trends"');
    });

    test('it should exclude pull request runs by default', async () => {
      const response = await request(testApp)
        .get('/trends?environment=TRENDSINT')
        .set('Cookie', [authTestUserWithUserRole.sessionCookie]);

      expect(response.statusCode).toBe(200);
      expect(response.text).not.toContain('PR only trend test');
      expect(response.text).toContain('Pull request runs are excluded');
    });

    test('it should include pull request runs when requested', async () => {
      const response = await request(testApp)
        .get('/trends?environment=TRENDSINT&includePR=true')
        .set('Cookie', [authTestUserWithUserRole.sessionCookie]);

      expect(response.statusCode).toBe(200);
      expect(response.text).toContain('PR only trend test');
      expect(response.text).not.toContain('Pull request runs are excluded');
    });

    test('it should filter runs by project', async () => {
      const response = await request(testApp)
        .get('/trends?environment=TRENDSINT&project=edge')
        .set('Cookie', [authTestUserWithUserRole.sessionCookie]);

      expect(response.statusCode).toBe(200);
      expect(response.text).toContain('Later trend test');
      expect(response.text).not.toContain('Trend failing test');
    });

    test('it should filter runs by start date', async () => {
      const later = new Date(reports[1].date);
      const laterDate = [
        later.getFullYear(),
        String(later.getMonth() + 1).padStart(2, '0'),
        String(later.getDate()).padStart(2, '0'),
      ].join('-');
      const response = await request(testApp)
        .get(`/trends?environment=TRENDSINT&start=${laterDate}`)
        .set('Cookie', [authTestUserWithUserRole.sessionCookie]);

      expect(response.statusCode).toBe(200);
      expect(response.text).toContain('Later trend test');
      expect(response.text).not.toContain('Trend failing test');
    });

    test('it should fall back to the report embedded in an older HTML report', async () => {
      const response = await request(testApp)
        .get('/trends?environment=LEGACYINT')
        .set('Cookie', [authTestUserWithUserRole.sessionCookie]);

      expect(response.statusCode).toBe(200);
      expect(response.text).toContain('administration permissions to private');
    });
  });
});
