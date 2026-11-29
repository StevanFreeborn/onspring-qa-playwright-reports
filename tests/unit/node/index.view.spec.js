import ejs from 'ejs';
import path from 'path';

describe('index view', () => {
  const indexPath = path.join(process.cwd(), 'views', 'pages', 'index.ejs');

  /**
   * @summary Renders the index view with the supplied reports.
   * @param {Array<object>} reports The reports to render.
   * @returns {Promise<string>} The rendered HTML.
   */
  function renderIndex(reports) {
    return ejs.renderFile(indexPath, {
      title: 'QA Playwright Reports',
      styles: ['index'],
      scripts: ['index'],
      reports,
      statuses: ['Pass'],
      workflows: ['ci'],
      environments: ['prod'],
    });
  }

  /**
   * @summary Builds a report view model for the index view.
   * @param {object} [overrides] Fields to override on the default report.
   * @returns {object} The report view model.
   */
  function buildReport(overrides = {}) {
    return {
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
      ...overrides,
    };
  }

  test('it should only render the Playwright link when no perf report exists', async () => {
    const html = await renderIndex([buildReport()]);

    expect(html).toContain('<h2>QA Reports</h2>');
    expect(html).toContain('/reports/1626355200000-prod-pass-ci-1-1/');
    expect(html).toContain('🎭 Playwright');
    expect(html).not.toContain('📈 Performance');
    expect(html).not.toContain('perf-summary.json');
    expect(html).not.toContain('hasperformancereport');
  });

  test('it should render perf links and badges when perf data exists', async () => {
    const html = await renderIndex([
      buildReport({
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
      }),
    ]);

    expect(html).toContain(
      '/reports/1626355200000-prod-pass-ci-1-1/perf-report.html'
    );
    expect(html).toContain(
      '/reports/1626355200000-prod-pass-ci-1-1/perf-summary.json'
    );
    expect(html).toContain('📈 Performance');
    expect(html).toContain('{ } JSON');
    expect(html).toContain('aria-label="Performance report"');
    expect(html).toContain('aria-label="Performance summary JSON"');
    expect(html).toContain('class="report-date"');
    expect(html).toContain('TTFB p50 <strong>35</strong>ms');
    expect(html).toContain('p95 <strong>80</strong>ms');
    expect(html).not.toContain('hasperformancereport');
    expect(html).not.toContain('performance:');
  });

  test('it should render perf links without badges when the summary is unreadable', async () => {
    const html = await renderIndex([
      buildReport({ hasPerformanceReport: true, performance: null }),
    ]);

    expect(html).toContain(
      '/reports/1626355200000-prod-pass-ci-1-1/perf-report.html'
    );
    expect(html).not.toContain('TTFB p50');
  });

  test('it should render a placeholder for missing percentile values', async () => {
    const html = await renderIndex([
      buildReport({
        hasPerformanceReport: true,
        performance: {
          envName: 'prod',
          maxParallel: '15',
          totalRequests: 120,
          errorRatePct: 1.7,
          durationMinutes: 12,
          ttfbP50: null,
          ttfbP95: null,
        },
      }),
    ]);

    expect(html).toContain('TTFB p50 <strong>—</strong>ms');
    expect(html).toContain('p95 <strong>—</strong>ms');
  });
});
