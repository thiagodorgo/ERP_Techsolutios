CREATE TABLE authority_queue_actions (
  position INTEGER PRIMARY KEY,
  action_json TEXT NOT NULL
);

CREATE TABLE authority_queue_import (
  id INTEGER PRIMARY KEY CHECK (id = 1)
);

CREATE TABLE checklist_acknowledgements (
  local_id TEXT NOT NULL PRIMARY KEY,
  run_id TEXT NOT NULL,
  acknowledged_by_name TEXT NOT NULL,
  acknowledged_by_role TEXT NOT NULL,
  acknowledged_at INTEGER NOT NULL,
  confirmed INTEGER NOT NULL DEFAULT 1,
  sync_status TEXT NOT NULL
);

CREATE TABLE checklist_attachments (
  local_id TEXT NOT NULL PRIMARY KEY,
  run_id TEXT NOT NULL,
  field_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  checksum TEXT,
  sync_status TEXT NOT NULL,
  local_blob_ref TEXT,
  upload_status TEXT NOT NULL DEFAULT 'pending',
  attachment_server_id TEXT,
  uploaded_at INTEGER,
  upload_error_code TEXT
);

CREATE TABLE checklist_markers (
  local_id TEXT NOT NULL PRIMARY KEY,
  run_id TEXT NOT NULL,
  type TEXT NOT NULL,
  label TEXT,
  description TEXT,
  position_label TEXT,
  sync_status TEXT NOT NULL
);

CREATE TABLE checklist_runs (
  local_id TEXT NOT NULL PRIMARY KEY,
  server_id TEXT,
  tenant_id TEXT NOT NULL,
  checklist_id TEXT NOT NULL,
  work_order_id TEXT NOT NULL,
  schema_version TEXT NOT NULL,
  status TEXT NOT NULL,
  executed_by_user_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  completed_at INTEGER,
  sync_status TEXT NOT NULL,
  answers_json TEXT NOT NULL DEFAULT '{}',
  kind TEXT NOT NULL DEFAULT 'collection'
);

CREATE TABLE checklist_schemas (
  id TEXT NOT NULL PRIMARY KEY,
  checklist_id TEXT NOT NULL,
  version TEXT NOT NULL,
  title TEXT NOT NULL,
  instructions TEXT,
  fields_json TEXT NOT NULL
);

CREATE TABLE checklist_templates (
  id TEXT NOT NULL PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  is_required INTEGER NOT NULL DEFAULT 0,
  linked_work_order_type TEXT,
  schema_version TEXT NOT NULL,
  status TEXT NOT NULL
);

CREATE TABLE expense_damage_draft (
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  report_id TEXT NOT NULL,
  slot TEXT NOT NULL CHECK (slot IN ('photo', 'receipt')),
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  capture_source TEXT NOT NULL,
  sha256 TEXT,
  bytes BLOB NOT NULL,
  PRIMARY KEY (tenant_id, user_id, report_id, slot)
);

CREATE TABLE expense_items (
  local_id TEXT NOT NULL PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  report_local_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  amount REAL NOT NULL,
  date INTEGER NOT NULL,
  city TEXT,
  vendor_name TEXT,
  server_id TEXT,
  vehicle_id TEXT,
  fuel_liters TEXT,
  odometer_km TEXT,
  damage_description TEXT
);

CREATE TABLE expense_receipts (
  local_id TEXT NOT NULL PRIMARY KEY,
  server_id TEXT,
  tenant_id TEXT NOT NULL,
  report_local_id TEXT,
  item_local_id TEXT,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  local_reference TEXT,
  sha256_hash TEXT,
  capture_source TEXT NOT NULL,
  upload_status TEXT NOT NULL,
  ocr_status TEXT NOT NULL,
  ocr_extracted_fields_json TEXT,
  user_reviewed_fields_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);

CREATE TABLE expense_reports (
  local_id TEXT NOT NULL PRIMARY KEY,
  server_id TEXT,
  tenant_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  title TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  status TEXT NOT NULL,
  advance_amount REAL,
  advance_tenant_id TEXT,
  created_at INTEGER,
  updated_at INTEGER,
  review_reason TEXT,
  status_checked_at INTEGER
);

CREATE TABLE field_location_events (
  local_id TEXT NOT NULL PRIMARY KEY,
  server_id TEXT,
  tenant_id TEXT NOT NULL,
  work_order_local_id TEXT NOT NULL,
  work_order_server_id TEXT,
  latitude REAL NOT NULL,
  longitude REAL NOT NULL,
  accuracy_meters REAL,
  heading_degrees REAL,
  speed_meters_per_second REAL,
  battery_level INTEGER,
  recorded_at INTEGER NOT NULL,
  sync_status TEXT NOT NULL,
  retry_count INTEGER NOT NULL DEFAULT 0,
  last_error_code TEXT,
  last_safe_error TEXT,
  created_at INTEGER NOT NULL,
  synced_at INTEGER
);

CREATE TABLE local_form_drafts (
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  form TEXT NOT NULL,
  record_id TEXT NOT NULL,
  field_id TEXT NOT NULL,
  values_json TEXT NOT NULL,
  PRIMARY KEY (tenant_id, user_id, form, record_id, field_id)
);

CREATE TABLE notices_cache (
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  notices_json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, user_id)
);

CREATE TABLE repair_photo_drafts (
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  client_action_id TEXT NOT NULL,
  process_id TEXT NOT NULL,
  presentation_id TEXT NOT NULL,
  position TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  captured_at INTEGER NOT NULL,
  local_blob_ref TEXT,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, user_id, client_action_id)
);

CREATE TABLE sync_actions (
  client_action_id TEXT NOT NULL PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  processed_at INTEGER,
  retry_count INTEGER NOT NULL,
  last_error_code TEXT,
  last_safe_error TEXT,
  user_id TEXT
);

CREATE TABLE technician_stock_cache (
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  items_json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, user_id)
);

CREATE TABLE telemetry_events (
  local_id TEXT NOT NULL PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT,
  client_action_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  captured_at INTEGER NOT NULL,
  latitude REAL,
  longitude REAL,
  accuracy_meters REAL,
  speed_kmh REAL,
  signal_type TEXT,
  app_version TEXT,
  work_order_id TEXT,
  refusal_reason TEXT,
  sync_status TEXT NOT NULL,
  retry_count INTEGER NOT NULL DEFAULT 0,
  last_error_code TEXT,
  last_safe_error TEXT,
  created_at INTEGER NOT NULL,
  synced_at INTEGER
);

CREATE TABLE work_order_evidence (
  local_id TEXT NOT NULL PRIMARY KEY,
  server_id TEXT,
  work_order_local_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  capture_source TEXT NOT NULL,
  checksum TEXT,
  sync_status TEXT NOT NULL,
  upload_status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  uploaded_at INTEGER,
  upload_error_code TEXT,
  local_blob_ref TEXT,
  caption TEXT
);

CREATE TABLE work_order_materials (
  local_id TEXT NOT NULL PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  work_order_local_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  unit TEXT NOT NULL,
  source TEXT NOT NULL,
  sync_status TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE work_order_service_notes (
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  work_order_local_id TEXT NOT NULL,
  diagnosis TEXT NOT NULL,
  execution TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, user_id, work_order_local_id)
);

CREATE TABLE work_order_timeline (
  local_id TEXT NOT NULL PRIMARY KEY,
  work_order_local_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  actor_user_id TEXT,
  note TEXT,
  from_status TEXT,
  to_status TEXT,
  sync_status TEXT NOT NULL
);

CREATE TABLE work_order_yard_options_cache (
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  yards_json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, user_id)
);

CREATE TABLE work_orders (
  local_id TEXT NOT NULL PRIMARY KEY,
  server_id TEXT,
  tenant_id TEXT NOT NULL,
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_document TEXT,
  customer_phone TEXT,
  service_address TEXT NOT NULL,
  latitude REAL,
  longitude REAL,
  status TEXT NOT NULL,
  priority TEXT NOT NULL,
  assigned_user_id TEXT,
  scheduled_at INTEGER,
  started_at INTEGER,
  arrived_at INTEGER,
  completed_at INTEGER,
  checklist_id TEXT,
  sync_status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER,
  service_type TEXT,
  vehicle_id TEXT,
  vehicle_plate TEXT,
  team_id TEXT,
  team_name TEXT,
  checkin_mode TEXT,
  checkin_plate_tail TEXT,
  destination_address TEXT,
  destination_latitude REAL,
  destination_longitude REAL,
  attended_vehicle_plate_masked TEXT,
  attended_vehicle_model TEXT,
  attended_vehicle_color TEXT,
  sla_due_at INTEGER
);

CREATE TABLE yard_entry_photo_drafts (
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  client_action_id TEXT NOT NULL,
  process_id TEXT NOT NULL,
  position TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  captured_at INTEGER NOT NULL,
  local_blob_ref TEXT,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, user_id, client_action_id)
);

CREATE TABLE yard_entry_photo_plans (
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  process_id TEXT NOT NULL,
  requirements_json TEXT NOT NULL,
  stored_positions_json TEXT NOT NULL DEFAULT '[]',
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, user_id, process_id)
);

CREATE TABLE yard_reception_drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  process_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  edits_json TEXT NOT NULL
);
