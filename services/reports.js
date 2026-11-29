import fs from 'fs';
import path from 'path';

const PERF_REPORT_FILE = 'perf-report.html';
const PERF_SUMMARY_FILE = 'perf-summary.json';
const MAX_PERF_SUMMARY_BYTES = 1024 * 1024;

/**
 * @typedef {object} PerformanceSummary A subset of the generated perf-summary.json used by the report list.
 * @property {string|null} envName The environment the perf run targeted.
 * @property {string|null} maxParallel The concurrency label used for the run.
 * @property {number|null} totalRequests The number of tracked requests.
 * @property {number|null} errorRatePct The percentage of tracked requests that failed.
 * @property {number|null} durationMinutes The duration of the run in minutes.
 * @property {number|null} ttfbP50 The median time to first byte in milliseconds.
 * @property {number|null} ttfbP95 The 95th percentile time to first byte in milliseconds.
 */

/**
 * @typedef {object} Report A report.
 * @property {number} date The date the report was published to the site in ms according to UTC.
 * @property {string} environment The environment the report was generated in.
 * @property {string} status The status of the report.
 * @property {string} path The directory name of the report.
 * @property {string} workflow The workflow that generated the report.
 * @property {string} number The workflow run number.
 * @property {string} attempt The workflow run attempt.
 * @property {string|undefined} pr The pull request identifier when applicable.
 * @property {boolean} hasPerformanceReport Whether a perf-report.html file is present.
 * @property {PerformanceSummary|null} performance Display fields read from perf-summary.json.
 */

/**
 * @summary Reads the display fields from a generated performance summary.
 * @param {string} summaryPath The path to the perf-summary.json file.
 * @returns {PerformanceSummary|null} The summary fields, or null when the file is missing or malformed.
 */
function readPerformanceSummary(summaryPath) {
  try {
    const raw = fs.readFileSync(summaryPath, 'utf8');

    if (Buffer.byteLength(raw, 'utf8') > MAX_PERF_SUMMARY_BYTES) {
      return null;
    }

    const data = JSON.parse(raw);
    const metadata = data?.metadata ?? {};
    const summary = data?.summary ?? {};

    return {
      envName: metadata.envName ?? null,
      maxParallel: metadata.maxParallel ?? null,
      totalRequests: summary.totalRequests ?? null,
      errorRatePct: summary.errorRatePct ?? null,
      durationMinutes: summary.durationMinutes ?? null,
      ttfbP50: summary.ttfb?.p50 ?? null,
      ttfbP95: summary.ttfb?.p95 ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * @summary The report service.
 */
export const reportsService = {
  /**
   * @summary Gets the test reports.
   * @returns {Array<Report>} The test reports.
   */
  getReports() {
    // report directory names contain the following pieces
    // of information in order listed delimited by "-"
    // + {date in ms}
    // + {environment}
    // + {status}
    // + {github workflow name}
    // + {github workflow run number}
    // + {github workflow run attempt}
    // + {pull request identifier} (only present if run on a pull request)
    //   i.e. PR_{pull request number}
    // this is currently enforced by the test CI workflow
    // maybe use database in future?
    const reportDir = './reports';

    if (fs.existsSync(reportDir) === false) {
      return [];
    }

    const reportNames = fs.readdirSync(reportDir);
    const reports = reportNames.map(reportName => {
      const [date, environment, status, workflow, number, attempt, pr] =
        reportName.split('-');
      const reportPath = path.join(reportDir, reportName);
      const hasPerformanceReport = fs.existsSync(
        path.join(reportPath, PERF_REPORT_FILE)
      );
      const performance = hasPerformanceReport
        ? readPerformanceSummary(path.join(reportPath, PERF_SUMMARY_FILE))
        : null;

      return {
        date: parseInt(date),
        environment,
        status,
        path: reportName,
        workflow,
        number,
        attempt,
        pr,
        hasPerformanceReport,
        performance,
      };
    });

    return reports.reverse();
  },
};
