import fs from 'fs';
import { reportsService } from '../../../services/reports.js';
import { jest } from '@jest/globals';

describe('reportService', () => {
  const reportNames = [
    '1626355200000-prod-pass-ci-1-1',
    '1626355200000-prod-pass-ci-1-2-PR_1',
  ];
  const reportWithPerf = reportNames[1];

  const perfSummary = {
    metadata: {
      envName: 'prod',
      maxParallel: '15',
      bucketMinutes: 2,
      metricFiles: 3,
    },
    summary: {
      totalRequests: 120,
      errorRequests: 2,
      errorRatePct: 1.7,
      runStartIso: '2026-11-28T00:00:00.000Z',
      runEndIso: '2026-11-28T00:12:00.000Z',
      durationMinutes: 12,
      peakActiveShards: 4,
      peakReqPerMin: 20,
      ttfb: {
        avg: 40,
        p50: 35,
        p90: 60,
        p95: 80,
        p99: 100,
        max: 150,
      },
      total: {
        avg: 50,
        p50: 45,
        p90: 70,
        p95: 90,
        p99: 110,
        max: 160,
      },
    },
    buckets: [],
    endpoints: [],
    slowestRequests: [],
  };

  let summaryJson;

  beforeEach(() => {
    summaryJson = JSON.stringify(perfSummary);

    jest.spyOn(fs, 'existsSync').mockImplementation(filePath => {
      if (filePath === './reports') {
        return true;
      }

      return (
        filePath.endsWith('perf-report.html') &&
        filePath.includes(reportWithPerf)
      );
    });
    jest.spyOn(fs, 'readdirSync').mockReturnValue(reportNames);
    jest.spyOn(fs, 'readFileSync').mockImplementation(filePath => {
      if (filePath.endsWith('perf-summary.json')) {
        return summaryJson;
      }

      return '';
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('it should have a getReports function', () => {
    expect(reportsService.getReports).toBeDefined();
  });

  describe('getReports', () => {
    test('it should return an empty array if reportDir does not exist', () => {
      jest.spyOn(fs, 'existsSync').mockReturnValue(false);

      const reports = reportsService.getReports();

      expect(reports).toEqual([]);
    });

    test('it should return an array of reports with perf artifacts when present', () => {
      const reports = reportsService.getReports();

      expect(reports).toEqual([
        {
          date: 1626355200000,
          environment: 'prod',
          status: 'pass',
          path: '1626355200000-prod-pass-ci-1-2-PR_1',
          workflow: 'ci',
          number: '1',
          attempt: '2',
          pr: 'PR_1',
          hasPerformanceReport: true,
          performance: {
            envName: 'prod',
            maxParallel: '15',
            totalRequests: 120,
            errorRatePct: 1.7,
            durationMinutes: 12,
            ttfbP50: 35,
            ttfbP95: 80,
          },
        },
        {
          date: 1626355200000,
          environment: 'prod',
          status: 'pass',
          path: '1626355200000-prod-pass-ci-1-1',
          workflow: 'ci',
          number: '1',
          attempt: '1',
          pr: undefined,
          hasPerformanceReport: false,
          performance: null,
        },
      ]);
    });

    test('it should return null performance data when the summary is malformed', () => {
      summaryJson = '{ not valid json';

      const reports = reportsService.getReports();

      expect(reports[0].hasPerformanceReport).toBe(true);
      expect(reports[0].performance).toBeNull();
    });

    test('it should return null performance data when the summary is too large', () => {
      summaryJson = 'x'.repeat(1024 * 1024 + 1);

      const reports = reportsService.getReports();

      expect(reports[0].hasPerformanceReport).toBe(true);
      expect(reports[0].performance).toBeNull();
    });
  });
});
