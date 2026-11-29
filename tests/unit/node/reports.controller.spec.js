import path from 'path';
import { resolveReportPath } from '../../../controllers/reports.js';

describe('reportsController', () => {
  describe('resolveReportPath', () => {
    const reportsRoot = path.resolve(process.cwd(), 'reports');

    test('it should have a resolveReportPath function', () => {
      expect(resolveReportPath).toBeDefined();
    });

    test('it should resolve a path inside the reports directory', () => {
      expect(
        resolveReportPath('/reports/my-report/perf-report.html', reportsRoot)
      ).toBe(path.join(reportsRoot, 'my-report', 'perf-report.html'));
    });

    test('it should resolve the reports directory root', () => {
      expect(resolveReportPath('/reports/', reportsRoot)).toBe(reportsRoot);
    });

    test('it should reject paths that traverse outside the reports directory', () => {
      expect(
        resolveReportPath('/reports/../package.json', reportsRoot)
      ).toBeNull();
      expect(
        resolveReportPath('/reports/foo/../../.env', reportsRoot)
      ).toBeNull();
    });

    test('it should reject sibling directories that share the reports prefix', () => {
      expect(resolveReportPath('/reports-other/foo', reportsRoot)).toBeNull();
    });
  });
});
