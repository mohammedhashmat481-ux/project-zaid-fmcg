import * as XLSX from 'xlsx';
import {
  buildLeadReportRows,
  formatReportDateShortIST,
  formatReportDateTimeFullIST,
  getIstTodayStamp,
  LEAD_REPORT_HEADERS
} from './exportLeadReportXLSX';

export interface CampaignMatrixRow {
  callerName: string;
  data: Record<string, number>;
  total: number;
}

export interface CampaignMatrixData {
  columns: string[];
  rows: CampaignMatrixRow[];
  totals: Record<string, number>;
  grandTotal: number;
}

export interface CampaignSummaryData {
  callsMade: number;
  hotLeads: number;
  logins: number;
  approved: number;
  disbursed: number;
  targetAchievement: number;
  campaignsAssigned?: number;
  totalLeadsAssigned?: number;
  leadsCalled?: number;
  yetToCall?: number;
  progressPct?: number;
}

export interface CampaignExportMeta {
  dateRange?: string;
  searchCaller?: string;
  roleLabel?: string;
  userLabel?: string;
}

const recomputeTotals = (matrix: CampaignMatrixData, isPercentage = false) => {
  const totals: Record<string, number> = {};
  let grandTotal = 0;
  for (const col of matrix.columns) {
    const sum = matrix.rows.reduce((acc, r) => acc + (Number(r.data?.[col]) || 0), 0);
    if (isPercentage) {
      totals[col] = matrix.rows.length > 0 ? Math.round(sum / matrix.rows.length) : 0;
    } else {
      totals[col] = sum;
      grandTotal += sum;
    }
  }
  if (isPercentage) {
    grandTotal = matrix.grandTotal;
  }
  return { totals, grandTotal };
};

const appendLeadDetailsSheet = (
  wb: XLSX.WorkBook,
  detailLeads: any[] | undefined,
  campaignName: string,
  metricTitle: string
) => {
  if (!Array.isArray(detailLeads) || detailLeads.length === 0) return;

  // Keep exact 1:1 pairing between each row and its own lead object via extraColumns callback
  const detailHeaders = [...LEAD_REPORT_HEADERS, 'Report Date (IST)', 'Caller'];
  const enrichedRows = buildLeadReportRows(
    detailLeads,
    campaignName === 'ALL' ? metricTitle : campaignName,
    (srcLead) => ({
      'Report Date (IST)': srcLead?.actionDate ? formatReportDateShortIST(srcLead.actionDate) : '',
      'Caller': srcLead?.callerName || ''
    })
  );

  const wsLeads = XLSX.utils.json_to_sheet(enrichedRows, { header: detailHeaders });
  const sample = enrichedRows.slice(0, 300);
  wsLeads['!cols'] = detailHeaders.map((h) => {
    let maxLen = h.length;
    sample.forEach((r: any) => {
      if (r[h] !== undefined && r[h] !== null) {
        maxLen = Math.max(maxLen, String(r[h]).length);
      }
    });
    return { wch: Math.max(maxLen + 3, 14) };
  });

  XLSX.utils.book_append_sheet(wb, wsLeads, 'Lead Details');
};

const normalizePeriodDisplay = (period: string): { label: string; upper: string } => {
  const p = String(period || 'Daily').trim().toLowerCase();
  if (p === 'annually' || p === 'annual') return { label: 'Annual', upper: 'ANNUAL' };
  if (p === 'monthly') return { label: 'Monthly', upper: 'MONTHLY' };
  return { label: 'Daily', upper: 'DAILY' };
};

/**
 * Exports the Daily, Monthly, or Annual Calling Matrix table with clear date/filter metadata,
 * exact reconciled totals, and an optional Lead Details sheet matching the exact KPI count 1:1.
 */
export const exportCampaignMatrixXLSX = (
  matrix: CampaignMatrixData,
  metricTitle: string = 'Calls Made',
  period: string = 'Daily',
  campaignName: string = 'ALL',
  meta?: CampaignExportMeta,
  detailLeads?: any[]
) => {
  const isPct = metricTitle.toLowerCase().includes('target') || metricTitle.toLowerCase().includes('progress');
  const { label: periodLabel, upper: periodUpper } = normalizePeriodDisplay(period);
  const { columns, rows } = matrix;
  const { totals, grandTotal } = recomputeTotals(matrix, isPct);

  const dateRangeLabel = meta?.dateRange || getIstTodayStamp();
  const generatedIst = formatReportDateTimeFullIST(new Date());

  const reportHeaderRows: (string | number)[][] = [
    [`${periodUpper} REPORT — ${metricTitle.toUpperCase()}`],
    ['Date / Period', dateRangeLabel, 'Campaign', campaignName === 'ALL' ? 'All Campaigns' : campaignName],
    [
      'Total Count',
      isPct ? `${grandTotal}%` : grandTotal,
      'Generated (IST)',
      generatedIst
    ],
    ...(meta?.searchCaller ? [['Caller Filter', meta.searchCaller]] : []),
    []
  ];

  const headers = ['Caller Name', ...columns, 'Total'];

  const dataRows: (string | number)[][] = rows.map((r) => {
    const rowValues = columns.map((col) => {
      const val = r.data[col];
      return val !== undefined && val !== null ? val : 0;
    });
    return [r.callerName, ...rowValues, isPct ? `${r.total}%` : r.total];
  });

  const footerRow: (string | number)[] = [
    'Total',
    ...columns.map((col) => totals[col] ?? 0),
    isPct ? `${grandTotal}%` : grandTotal
  ];

  const fullData = [...reportHeaderRows, headers, ...dataRows, footerRow];

  const ws = XLSX.utils.aoa_to_sheet(fullData);
  ws['!cols'] = [
    { wch: 26 },
    ...columns.map(() => ({ wch: 11 })),
    { wch: 14 }
  ];

  const wb = XLSX.utils.book_new();
  const sheetLabel = `${periodLabel} Matrix`.slice(0, 31);
  XLSX.utils.book_append_sheet(wb, ws, sheetLabel);

  // Append exact Lead Details sheet so user can verify every single record 1:1
  appendLeadDetailsSheet(wb, detailLeads, campaignName, metricTitle);

  const cleanCamp = campaignName.replace(/[^a-zA-Z0-9_-]/g, '_');
  const cleanMetric = metricTitle.replace(/[^a-zA-Z0-9_-]/g, '_');
  const cleanDate = dateRangeLabel.replace(/[^a-zA-Z0-9_-]/g, '_');
  const filename = `Campaign_${periodLabel}_${cleanMetric}_${cleanCamp}_${cleanDate}.xlsx`;

  XLSX.writeFile(wb, filename);
};

/**
 * Exports individual KPI dataset when clicking the pill download button on any of the 6 cards.
 * Always includes a clear header, reconciled Total row, and exact Lead Details sheet (1:1 with card count).
 */
export const exportCampaignKPIDataset = (
  kpiType: 'dials' | 'hot' | 'logins' | 'approved' | 'disbursed' | 'target' | 'campaigns' | 'leads' | 'called' | 'pending' | 'progress',
  summary: CampaignSummaryData,
  matrix: CampaignMatrixData,
  campaignName: string = 'ALL',
  period: string = 'Daily',
  meta?: CampaignExportMeta,
  detailLeads?: any[]
) => {
  const dateRangeLabel = meta?.dateRange || getIstTodayStamp();
  const cleanDate = dateRangeLabel.replace(/[^a-zA-Z0-9_-]/g, '_');
  const { label: periodLabel, upper: periodUpper } = normalizePeriodDisplay(period);
  const generatedIst = formatReportDateTimeFullIST(new Date());

  if (kpiType === 'dials') {
    exportCampaignMatrixXLSX(matrix, 'Calls Made', periodLabel, campaignName, meta, detailLeads);
    return;
  }

  const metricMetaMap: Record<string, { title: string; colLabel: string; sheetName: string; filePrefix: string; isPct?: boolean }> = {
    hot: { title: 'Hot Leads', colLabel: 'Hot Leads Count', sheetName: 'Hot Leads Summary', filePrefix: 'Hot_Leads' },
    logins: { title: 'Logins', colLabel: 'Logins Count', sheetName: 'Logins Summary', filePrefix: 'Logins' },
    approved: { title: 'Approved Leads', colLabel: 'Approved Leads', sheetName: 'Approved Summary', filePrefix: 'Approved_Leads' },
    disbursed: { title: 'Disbursed Loans', colLabel: 'Disbursed Loans', sheetName: 'Disbursed Summary', filePrefix: 'Disbursed_Loans' },
    target: { title: 'Target Achievement', colLabel: 'Target Achievement %', sheetName: 'Target Achievement', filePrefix: 'Target_Achievement', isPct: true },
    leads: { title: 'Total Assigned Leads', colLabel: 'Total Assigned Leads', sheetName: 'Assigned Leads', filePrefix: 'Total_Leads_Assigned' },
    called: { title: 'Leads Called', colLabel: 'Leads Called', sheetName: 'Leads Called', filePrefix: 'Leads_Called' },
    pending: { title: 'Pending Leads (Yet To Call)', colLabel: 'Pending Leads', sheetName: 'Pending Leads', filePrefix: 'Yet_To_Call' },
    progress: { title: 'Performance Progress', colLabel: 'Performance Metric', sheetName: 'Progress Summary', filePrefix: 'Campaign_Progress' }
  };

  const wb = XLSX.utils.book_new();

  if (kpiType === 'campaigns') {
    const rows = [
      [`${periodLabel.toUpperCase()} CAMPAIGN SUMMARY REPORT`],
      ['Date / Period', dateRangeLabel, 'Campaign', campaignName === 'ALL' ? 'All Campaigns' : campaignName],
      ['Generated (IST)', generatedIst],
      [],
      ['Sl.No.', 'Campaign Metric', 'Value'],
      [1, 'Calls Made', summary.callsMade],
      [2, 'Hot Leads', summary.hotLeads],
      [3, 'Logins', summary.logins],
      [4, 'Approved', summary.approved],
      [5, 'Disbursed', summary.disbursed],
      [6, 'Target Achievement', `${summary.targetAchievement}%`]
    ];
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = [{ wch: 10 }, { wch: 28 }, { wch: 18 }, { wch: 22 }];
    XLSX.utils.book_append_sheet(wb, ws, 'Campaign Summary');
    XLSX.writeFile(wb, `Campaign_Summary_${periodLabel}_${cleanDate}.xlsx`);
    return;
  }

  const cfg = metricMetaMap[kpiType];
  if (!cfg) return;

  const isPct = Boolean(cfg.isPct);
  const { grandTotal } = recomputeTotals(matrix, isPct);

  const headerBlock: (string | number)[][] = [
    [`${periodUpper} REPORT — ${cfg.title.toUpperCase()}`],
    ['Date / Period', dateRangeLabel, 'Campaign', campaignName === 'ALL' ? 'All Campaigns' : campaignName],
    ['Total', isPct ? `${grandTotal}%` : grandTotal, 'Generated (IST)', generatedIst],
    ...(meta?.searchCaller ? [['Caller Filter', meta.searchCaller]] : []),
    []
  ];

  const tableHeaders = ['Sl.No.', 'Telecaller Name', cfg.colLabel];
  const callerRows = matrix.rows.map((r, i) => [
    i + 1,
    r.callerName,
    isPct ? `${r.total}%` : r.total
  ]);
  const totalRow: (string | number)[] = [
    '',
    'Total',
    isPct ? `${grandTotal}%` : grandTotal
  ];

  const ws = XLSX.utils.aoa_to_sheet([...headerBlock, tableHeaders, ...callerRows, totalRow]);
  ws['!cols'] = [{ wch: 14 }, { wch: 28 }, { wch: 22 }, { wch: 24 }];
  XLSX.utils.book_append_sheet(wb, ws, cfg.sheetName.slice(0, 31));

  // Append exact deduplicated Lead Details sheet matching the Total count 1:1
  appendLeadDetailsSheet(wb, detailLeads, campaignName, cfg.title);

  XLSX.writeFile(wb, `${cfg.filePrefix}_${periodLabel}_Report_${cleanDate}.xlsx`);
};
