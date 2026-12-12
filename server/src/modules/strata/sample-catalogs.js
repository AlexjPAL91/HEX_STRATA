// Sample table catalogs for the databases in Strata's estate (all but Axis's own, which is read live).
// Each table: [schema, table, rows, size in MB, note, columns]. Columns are "name type", with * for the primary key,
// >table.column for a foreign key, and ~table.column for a lookup (a link not enforced by the database).
// Loaded by the seed only when sample data is on; a real catalog loaded in Strata replaces a sample one.

export const SAMPLE_CATALOGS = {
  'MES Monterrey': [
    ['prod', 'lines', 14, 0.1, 'Production lines in the plant', ['line_id int*', 'name nvarchar', 'area nvarchar', 'capacity_per_hr int']],
    ['prod', 'shifts', 3210, 0.6, 'Shifts and crews', ['shift_id int*', 'line_id int>lines.line_id', 'starts datetime', 'crew nvarchar']],
    ['prod', 'materials', 4820, 2, 'Materials and parts used on the lines', ['material_id int*', 'part_no nvarchar', 'description nvarchar', 'uom nvarchar']],
    ['prod', 'work_orders', 182400, 96, 'Production work orders from SAP', ['wo_id int*', 'line_id int>lines.line_id', 'material_id int>materials.material_id', 'qty_planned int', 'status nvarchar']],
    ['prod', 'operations', 1460300, 610, 'Each step of a work order', ['op_id bigint*', 'wo_id int>work_orders.wo_id', 'shift_id int>shifts.shift_id', 'qty_good int', 'qty_scrap int']],
    ['prod', 'batches', 96500, 40, 'Batches and lot numbers', ['batch_id int*', 'wo_id int>work_orders.wo_id', 'lot_no nvarchar', 'produced datetime']],
    ['quality', 'inspections', 220500, 120, 'Quality checks at each station', ['inspection_id int*', 'batch_id int>batches.batch_id', 'result nvarchar', 'inspector nvarchar']],
    ['quality', 'defects', 38900, 18, 'Defects found and their cause', ['defect_id int*', 'inspection_id int>inspections.inspection_id', 'code nvarchar~defect_codes.code', 'qty int']],
    ['quality', 'defect_codes', 160, 0.05, 'Reference list of defect causes', ['code nvarchar*', 'description nvarchar', 'category nvarchar']],
    ['maint', 'assets', 1240, 0.4, 'Machines on the lines', ['asset_id int*', 'line_id int>lines.line_id', 'tag nvarchar', 'model nvarchar']],
    ['maint', 'downtime', 61200, 22, 'Stoppages and their reasons', ['event_id int*', 'asset_id int>assets.asset_id', 'shift_id int>shifts.shift_id', 'minutes int', 'reason nvarchar']],
  ],
  EBSPRD: [
    ['GL', 'GL_LEDGERS', 6, 0.1, 'Ledgers per legal entity', ['LEDGER_ID number*', 'NAME varchar2', 'CURRENCY_CODE varchar2~FND_CURRENCIES.CURRENCY_CODE']],
    ['GL', 'GL_PERIODS', 480, 0.2, 'Accounting periods', ['PERIOD_NAME varchar2*', 'START_DATE date', 'END_DATE date', 'STATUS varchar2']],
    ['GL', 'GL_CODE_COMBINATIONS', 182000, 140, 'Chart of accounts combinations', ['CODE_COMBINATION_ID number*', 'SEGMENT1 varchar2', 'SEGMENT2 varchar2', 'SEGMENT3 varchar2', 'ENABLED_FLAG varchar2']],
    ['GL', 'GL_JE_HEADERS', 2450000, 1900, 'Journal entries', ['JE_HEADER_ID number*', 'LEDGER_ID number>GL_LEDGERS.LEDGER_ID', 'PERIOD_NAME varchar2>GL_PERIODS.PERIOD_NAME', 'JE_SOURCE varchar2', 'STATUS varchar2']],
    ['GL', 'GL_JE_LINES', 38600000, 52000, 'Journal lines', ['JE_HEADER_ID number*>GL_JE_HEADERS.JE_HEADER_ID', 'JE_LINE_NUM number*', 'CODE_COMBINATION_ID number>GL_CODE_COMBINATIONS.CODE_COMBINATION_ID', 'ENTERED_DR number', 'ENTERED_CR number']],
    ['AP', 'AP_SUPPLIERS', 41200, 60, 'Suppliers', ['VENDOR_ID number*', 'VENDOR_NAME varchar2', 'SEGMENT1 varchar2', 'ENABLED_FLAG varchar2']],
    ['AP', 'AP_SUPPLIER_SITES_ALL', 88300, 140, 'Supplier sites, with bank and payment terms', ['VENDOR_SITE_ID number*', 'VENDOR_ID number>AP_SUPPLIERS.VENDOR_ID', 'ORG_ID number', 'PAY_GROUP varchar2']],
    ['AP', 'AP_INVOICES_ALL', 3120000, 4100, 'Supplier invoices', ['INVOICE_ID number*', 'VENDOR_ID number>AP_SUPPLIERS.VENDOR_ID', 'VENDOR_SITE_ID number>AP_SUPPLIER_SITES_ALL.VENDOR_SITE_ID', 'INVOICE_AMOUNT number', 'INVOICE_CURRENCY_CODE varchar2~FND_CURRENCIES.CURRENCY_CODE']],
    ['AP', 'AP_INVOICE_LINES_ALL', 9800000, 9600, 'Invoice lines', ['INVOICE_ID number*>AP_INVOICES_ALL.INVOICE_ID', 'LINE_NUMBER number*', 'AMOUNT number', 'PO_HEADER_ID number>PO_HEADERS_ALL.PO_HEADER_ID']],
    ['AP', 'AP_CHECKS_ALL', 1480000, 1500, 'Payments made', ['CHECK_ID number*', 'VENDOR_ID number>AP_SUPPLIERS.VENDOR_ID', 'AMOUNT number', 'CHECK_DATE date', 'STATUS_LOOKUP_CODE varchar2']],
    ['AP', 'AP_INVOICE_PAYMENTS_ALL', 3010000, 1300, 'Which payment paid which invoice', ['INVOICE_PAYMENT_ID number*', 'INVOICE_ID number>AP_INVOICES_ALL.INVOICE_ID', 'CHECK_ID number>AP_CHECKS_ALL.CHECK_ID', 'AMOUNT number']],
    ['AR', 'HZ_PARTIES', 96000, 210, 'Customers and other parties', ['PARTY_ID number*', 'PARTY_NAME varchar2', 'PARTY_TYPE varchar2']],
    ['AR', 'HZ_CUST_ACCOUNTS', 52000, 70, 'Customer accounts', ['CUST_ACCOUNT_ID number*', 'PARTY_ID number>HZ_PARTIES.PARTY_ID', 'ACCOUNT_NUMBER varchar2', 'STATUS varchar2']],
    ['AR', 'RA_CUSTOMER_TRX_ALL', 2280000, 3400, 'Customer invoices and credit memos', ['CUSTOMER_TRX_ID number*', 'BILL_TO_CUSTOMER_ID number>HZ_CUST_ACCOUNTS.CUST_ACCOUNT_ID', 'TRX_NUMBER varchar2', 'TRX_DATE date']],
    ['AR', 'RA_CUSTOMER_TRX_LINES_ALL', 7400000, 8800, 'Customer invoice lines', ['CUSTOMER_TRX_LINE_ID number*', 'CUSTOMER_TRX_ID number>RA_CUSTOMER_TRX_ALL.CUSTOMER_TRX_ID', 'INVENTORY_ITEM_ID number>MTL_SYSTEM_ITEMS_B.INVENTORY_ITEM_ID', 'EXTENDED_AMOUNT number']],
    ['AR', 'AR_CASH_RECEIPTS_ALL', 1650000, 1700, 'Money received from customers', ['CASH_RECEIPT_ID number*', 'PAY_FROM_CUSTOMER number>HZ_CUST_ACCOUNTS.CUST_ACCOUNT_ID', 'AMOUNT number', 'RECEIPT_DATE date']],
    ['INV', 'MTL_SYSTEM_ITEMS_B', 610000, 2300, 'Items', ['INVENTORY_ITEM_ID number*', 'ORGANIZATION_ID number*', 'SEGMENT1 varchar2', 'DESCRIPTION varchar2']],
    ['INV', 'MTL_ONHAND_QUANTITIES', 1240000, 900, 'Stock on hand', ['INVENTORY_ITEM_ID number>MTL_SYSTEM_ITEMS_B.INVENTORY_ITEM_ID', 'ORGANIZATION_ID number', 'SUBINVENTORY_CODE varchar2', 'TRANSACTION_QUANTITY number']],
    ['INV', 'MTL_MATERIAL_TRANSACTIONS', 41200000, 61000, 'Every stock movement', ['TRANSACTION_ID number*', 'INVENTORY_ITEM_ID number>MTL_SYSTEM_ITEMS_B.INVENTORY_ITEM_ID', 'TRANSACTION_TYPE_ID number', 'TRANSACTION_QUANTITY number']],
    ['PO', 'PO_HEADERS_ALL', 880000, 1100, 'Purchase orders', ['PO_HEADER_ID number*', 'VENDOR_ID number>AP_SUPPLIERS.VENDOR_ID', 'SEGMENT1 varchar2', 'AUTHORIZATION_STATUS varchar2']],
    ['PO', 'PO_LINES_ALL', 3300000, 3900, 'Purchase order lines', ['PO_LINE_ID number*', 'PO_HEADER_ID number>PO_HEADERS_ALL.PO_HEADER_ID', 'ITEM_ID number>MTL_SYSTEM_ITEMS_B.INVENTORY_ITEM_ID', 'UNIT_PRICE number']],
    ['FND', 'FND_CURRENCIES', 190, 0.1, 'Currencies', ['CURRENCY_CODE varchar2*', 'NAME varchar2', 'PRECISION number']],
  ],
  S4P: [
    ['FI', 'T001', 18, 0.1, 'Company codes', ['MANDT nvarchar*', 'BUKRS nvarchar*', 'BUTXT nvarchar', 'WAERS nvarchar']],
    ['FI', 'SKA1', 9200, 4, 'G/L accounts', ['KTOPL nvarchar*', 'SAKNR nvarchar*', 'XBILK nvarchar']],
    ['FI', 'BKPF', 6100000, 7200, 'Accounting document headers', ['BUKRS nvarchar*>T001.BUKRS', 'BELNR nvarchar*', 'GJAHR nvarchar*', 'BLART nvarchar', 'BUDAT date']],
    ['FI', 'ACDOCA', 96400000, 188000, 'Universal journal: every financial line', ['RLDNR nvarchar*', 'RBUKRS nvarchar*>T001.BUKRS', 'BELNR nvarchar*>BKPF.BELNR', 'DOCLN nvarchar*', 'RACCT nvarchar>SKA1.SAKNR', 'HSL decimal']],
    ['FI', 'BSEG', 21300000, 31000, 'Document line items (compatibility view data)', ['BUKRS nvarchar*>BKPF.BUKRS', 'BELNR nvarchar*>BKPF.BELNR', 'GJAHR nvarchar*', 'BUZEI nvarchar*', 'LIFNR nvarchar>LFA1.LIFNR', 'KUNNR nvarchar>KNA1.KUNNR']],
    ['MM', 'LFA1', 23800, 30, 'Suppliers', ['MANDT nvarchar*', 'LIFNR nvarchar*', 'NAME1 nvarchar', 'LAND1 nvarchar']],
    ['MM', 'MARA', 480000, 900, 'Materials', ['MANDT nvarchar*', 'MATNR nvarchar*', 'MTART nvarchar', 'MATKL nvarchar']],
    ['MM', 'MARC', 1310000, 2100, 'Materials per plant', ['MATNR nvarchar*>MARA.MATNR', 'WERKS nvarchar*', 'DISMM nvarchar']],
    ['MM', 'EKKO', 720000, 880, 'Purchase order headers', ['EBELN nvarchar*', 'BUKRS nvarchar>T001.BUKRS', 'LIFNR nvarchar>LFA1.LIFNR', 'BEDAT date']],
    ['MM', 'EKPO', 2900000, 3600, 'Purchase order items', ['EBELN nvarchar*>EKKO.EBELN', 'EBELP nvarchar*', 'MATNR nvarchar>MARA.MATNR', 'MENGE decimal', 'NETPR decimal']],
    ['SD', 'KNA1', 31000, 40, 'Customers', ['MANDT nvarchar*', 'KUNNR nvarchar*', 'NAME1 nvarchar', 'LAND1 nvarchar']],
    ['SD', 'VBAK', 1180000, 1500, 'Sales order headers', ['VBELN nvarchar*', 'KUNNR nvarchar>KNA1.KUNNR', 'AUDAT date', 'NETWR decimal']],
    ['SD', 'VBAP', 4400000, 5200, 'Sales order items', ['VBELN nvarchar*>VBAK.VBELN', 'POSNR nvarchar*', 'MATNR nvarchar>MARA.MATNR', 'KWMENG decimal']],
  ],
  PAL_DW: [
    ['STAGING', 'STG_EBS_GL', 41000000, 21000, 'GL lines landed from EBSPRD by GoldenGate', ['JE_HEADER_ID number', 'JE_LINE_NUM number', 'CODE_COMBINATION_ID number', 'AMOUNT number', 'LOADED_AT timestamp']],
    ['STAGING', 'STG_S4_ACDOCA', 98000000, 52000, 'Universal journal landed from S4P by SLT', ['RBUKRS varchar', 'BELNR varchar', 'DOCLN varchar', 'HSL number', 'LOADED_AT timestamp']],
    ['STAGING', 'STG_MES_WO', 190000, 80, 'Work orders from MES Monterrey, nightly', ['WO_ID number', 'LINE_ID number', 'QTY_PLANNED number', 'LOADED_AT timestamp']],
    ['CORE', 'DIM_DATE', 7300, 1, 'Calendar', ['DATE_KEY number*', 'CAL_DATE date', 'FISCAL_PERIOD varchar']],
    ['CORE', 'DIM_PLANT', 14, 0.1, 'The 14 plants', ['PLANT_KEY number*', 'PLANT_CODE varchar', 'COUNTRY varchar']],
    ['CORE', 'DIM_SUPPLIER', 52000, 40, 'One golden supplier record from EBS and SAP', ['SUPPLIER_KEY number*', 'EBS_VENDOR_ID number', 'S4_LIFNR varchar', 'NAME varchar']],
    ['CORE', 'DIM_CUSTOMER', 61000, 50, 'One golden customer record', ['CUSTOMER_KEY number*', 'EBS_CUST_ACCOUNT_ID number', 'S4_KUNNR varchar', 'NAME varchar']],
    ['CORE', 'DIM_MATERIAL', 820000, 600, 'Materials across EBS and SAP', ['MATERIAL_KEY number*', 'EBS_ITEM_ID number', 'S4_MATNR varchar', 'DESCRIPTION varchar']],
    ['CORE', 'FACT_GL', 139000000, 64000, 'Every GL line, both ERPs, in USD', ['DATE_KEY number>DIM_DATE.DATE_KEY', 'PLANT_KEY number>DIM_PLANT.PLANT_KEY', 'ACCOUNT varchar', 'AMOUNT_USD number']],
    ['CORE', 'FACT_AP_INVOICE', 9100000, 5200, 'Supplier invoices', ['DATE_KEY number>DIM_DATE.DATE_KEY', 'SUPPLIER_KEY number>DIM_SUPPLIER.SUPPLIER_KEY', 'PLANT_KEY number>DIM_PLANT.PLANT_KEY', 'AMOUNT_USD number']],
    ['CORE', 'FACT_SALES', 22000000, 11000, 'Sales lines', ['DATE_KEY number>DIM_DATE.DATE_KEY', 'CUSTOMER_KEY number>DIM_CUSTOMER.CUSTOMER_KEY', 'MATERIAL_KEY number>DIM_MATERIAL.MATERIAL_KEY', 'NET_USD number']],
    ['CORE', 'FACT_PRODUCTION', 3100000, 1400, 'Output and scrap by line and shift', ['DATE_KEY number>DIM_DATE.DATE_KEY', 'PLANT_KEY number>DIM_PLANT.PLANT_KEY', 'MATERIAL_KEY number>DIM_MATERIAL.MATERIAL_KEY', 'QTY_GOOD number', 'QTY_SCRAP number']],
    ['MARTS', 'SPEND_CUBE', 2400000, 900, 'Spend by supplier, category and plant', ['SUPPLIER_KEY number~DIM_SUPPLIER.SUPPLIER_KEY', 'PLANT_KEY number~DIM_PLANT.PLANT_KEY', 'PERIOD varchar', 'SPEND_USD number']],
    ['MARTS', 'CASH_FORECAST', 9100, 3, '13-week cash forecast feed for Treasury', ['WEEK_START date', 'ENTITY varchar', 'INFLOW_USD number', 'OUTFLOW_USD number']],
  ],
  'Oracle Fusion ERP': [
    ['POZ', 'POZ_SUPPLIERS', 18400, 22, 'Suppliers on the portal (BI extract)', ['VENDOR_ID number*', 'SEGMENT1 varchar2', 'VENDOR_NAME varchar2']],
    ['POZ', 'POZ_SUPPLIER_SITES_ALL_M', 30100, 40, 'Supplier sites', ['VENDOR_SITE_ID number*', 'VENDOR_ID number>POZ_SUPPLIERS.VENDOR_ID', 'PRC_BU_ID number']],
    ['POR', 'POR_REQUISITION_HEADERS_ALL', 210000, 260, 'Requisitions', ['REQUISITION_HEADER_ID number*', 'REQUISITION_NUMBER varchar2', 'DOCUMENT_STATUS varchar2']],
    ['POR', 'POR_REQUISITION_LINES_ALL', 640000, 700, 'Requisition lines', ['REQUISITION_LINE_ID number*', 'REQUISITION_HEADER_ID number>POR_REQUISITION_HEADERS_ALL.REQUISITION_HEADER_ID', 'VENDOR_ID number>POZ_SUPPLIERS.VENDOR_ID']],
    ['PO', 'PO_HEADERS_ALL', 190000, 240, 'Purchase orders', ['PO_HEADER_ID number*', 'VENDOR_ID number>POZ_SUPPLIERS.VENDOR_ID', 'DOCUMENT_STATUS varchar2']],
    ['PO', 'PO_LINES_ALL', 580000, 640, 'Purchase order lines', ['PO_LINE_ID number*', 'PO_HEADER_ID number>PO_HEADERS_ALL.PO_HEADER_ID', 'REQUISITION_LINE_ID number~POR_REQUISITION_LINES_ALL.REQUISITION_LINE_ID']],
  ],
  TRSDB: [
    ['ref', 'currencies', 168, 0.05, 'ISO currencies', ['code char*', 'name nvarchar', 'decimals tinyint']],
    ['ref', 'bic_directory', 128000, 60, 'Bank identifier codes', ['bic nvarchar*', 'bank_name nvarchar', 'country char']],
    ['ref', 'fx_rates', 412000, 50, 'Daily rates', ['rate_date date*', 'from_ccy char*>currencies.code', 'to_ccy char*>currencies.code', 'rate decimal']],
    ['bank', 'accounts', 13, 0.02, 'The 13 bank accounts at 9 banks', ['account_id int*', 'bic nvarchar>bic_directory.bic', 'iban nvarchar', 'currency char>currencies.code']],
    ['bank', 'statements', 61400, 30, 'Daily statements (BAI2, MT940, CAMT.053)', ['statement_id int*', 'account_id int>accounts.account_id', 'statement_date date', 'format nvarchar', 'checksum_sha256 nvarchar']],
    ['bank', 'statement_lines', 2840000, 1100, 'Every statement line', ['line_id bigint*', 'statement_id int>statements.statement_id', 'amount decimal', 'reference nvarchar', 'matched_payment_id int~payments.payment_id']],
    ['pay', 'payment_runs', 9800, 4, 'Payment runs sent for approval', ['run_id int*', 'account_id int>accounts.account_id', 'run_date date', 'status nvarchar']],
    ['pay', 'payments', 1260000, 520, 'Each payment in a run', ['payment_id int*', 'run_id int>payment_runs.run_id', 'beneficiary_bic nvarchar~bic_directory.bic', 'amount decimal', 'currency char>currencies.code']],
    ['pay', 'payment_files', 9600, 12, 'Files sent to the banks', ['file_id int*', 'run_id int>payment_runs.run_id', 'format nvarchar', 'checksum_sha256 nvarchar', 'bank_ack nvarchar']],
    ['loans', 'facilities', 22, 0.02, 'Loan and credit facilities', ['facility_id int*', 'lender nvarchar', 'limit_amount decimal', 'currency char>currencies.code']],
    ['loans', 'drawdowns', 640, 0.2, 'Drawdowns and repayments', ['drawdown_id int*', 'facility_id int>facilities.facility_id', 'amount decimal', 'value_date date']],
  ],
  'IoT telemetry': [
    ['telemetry', 'sites', 14, 0.01, 'Plants sending data', ['_id objectId*', 'plant_code string', 'timezone string']],
    ['telemetry', 'devices', 8600, 6, 'Sensors and gateways', ['_id objectId*', 'site_id objectId~sites._id', 'kind string', 'firmware string']],
    ['telemetry', 'readings', 2900000000, 2900000, 'Raw readings (time series, 30 days)', ['_id objectId*', 'device_id objectId~devices._id', 'ts date', 'value double']],
    ['telemetry', 'alerts', 412000, 300, 'Threshold alerts', ['_id objectId*', 'device_id objectId~devices._id', 'rule string', 'raised date']],
    ['rollups', 'hourly', 61000000, 41000, 'Hourly averages kept for two years', ['_id objectId*', 'device_id objectId~devices._id', 'hour date', 'avg double', 'max double']],
  ],
  psa_core: [
    ['main', 'clients', 48, 0.02, 'Clients', ['id integer*', 'name text', 'sector text']],
    ['main', 'projects', 120, 0.05, 'Projects', ['id integer*', 'client_id integer>clients.id', 'name text', 'status text']],
    ['main', 'people', 48, 0.02, 'People', ['id integer*', 'name text', 'role text']],
    ['main', 'rates', 96, 0.02, 'Bill rates', ['id integer*', 'person_id integer>people.id', 'rate real']],
    ['main', 'tasks', 1800, 0.4, 'Tasks', ['id integer*', 'project_id integer>projects.id', 'owner_id integer>people.id', 'status text']],
    ['main', 'time_entries', 22000, 3, 'Hours booked', ['id integer*', 'task_id integer>tasks.id', 'person_id integer>people.id', 'hours real']],
    ['main', 'expenses', 3100, 0.6, 'Expenses', ['id integer*', 'project_id integer>projects.id', 'amount real']],
    ['main', 'invoices', 640, 0.2, 'Invoices', ['id integer*', 'client_id integer>clients.id', 'project_id integer>projects.id', 'amount real']],
  ],
};

/** Turn one database's sample into the rows stored in strata_catalog_tables and strata_catalog_links. */
export function expandSample(list) {
  const tables = [], links = [];
  const where = new Map(list.map(([schema, table]) => [table, schema]));
  for (const [schema, table, rows, mb, note, cols] of list) {
    const columns = cols.map((spec) => {
      const m = spec.match(/^(\S+)\s+([^*>~]+?)(\*)?(?:([>~])(\S+)\.(\S+))?$/);
      const [, name, type, pk, kind, toTable, toCol] = m;
      if (kind) links.push({ fromSchema: schema, fromTable: table, fromCols: [name], toSchema: where.get(toTable) || schema, toTable, toCols: [toCol], kind: kind === '>' ? 'fk' : 'lookup' });
      return { name, type: type.trim(), pk: !!pk, fk: kind === '>', lookup: kind === '~', notnull: !!pk };
    });
    tables.push({ schema, name: table, rows, size: Math.round(mb * 1024 * 1024), note, columns });
  }
  return { tables, links };
}
