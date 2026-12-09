export type WindowLabel = 'pet_window' | 'bubble_window' | 'workbench_window';
export type WindowRole = 'pet' | 'bubble' | 'workbench';

export type AvatarState =
  'idle' | 'listening' | 'thinking' | 'speaking' | 'happy' | 'concerned' | 'reminding' | 'sleepy';

export type HealthStatus = 'green' | 'yellow' | 'red';
export type KillSwitchMode = 'normal' | 'dnd' | 'kill';
export type LlmMode = 'mock' | 'replay' | 'live';
export type ProviderKind = 'antigravity' | 'openai_compat' | 'l0_template' | 'mock' | 'replay';
export type WorkbenchRoute = 'today' | 'calendar' | 'proposals' | 'profile' | 'quota' | 'health';
export type PetInteractAction = 'poke' | 'click' | 'double_click' | 'drag_start' | 'drag_end';
export type ShutdownReason = 'app_exit' | 'restart' | 'panic';
export type ChatTurnModeOverride = 'auto' | 'l0' | 'live' | 'fallback';
export type ChatTurnStatus = 'completed' | 'cancelled' | 'fallback' | 'error';

export interface RuntimeConfig {
  http_base_url: string;
  ws_url: string;
  port: number;
  auth_token: string;
  data_dir: string;
  dev_mode: boolean;
  protocol_version: 'm0-v1';
}

export interface HealthResponse {
  status: 'ok' | 'shutting_down';
  protocol_version: 'm0-v1';
  llm_mode: LlmMode;
  active_provider?: ProviderKind;
  safe_mode?: boolean;
  kill_switch_mode?: KillSwitchMode;
  active_pack_id?: string;
}

export interface BubbleAction {
  action_id: string;
  label: string;
  style?: 'primary' | 'secondary' | 'danger';
}

export interface BubblePayload {
  bubble_id: string;
  text: string;
  severity: 'info' | 'reminder' | 'warning' | 'proposal';
  actions: BubbleAction[];
  auto_dismiss_ms?: number | null;
}

export interface StateSnapshot {
  avatar_state: AvatarState;
  active_pack_id: string;
  runtime_health: HealthStatus;
  kill_switch_mode: KillSwitchMode;
  llm_mode: LlmMode;
  active_bubble: BubblePayload | null;
  safe_mode?: boolean;
  active_provider?: ProviderKind;
}

export type ClientMessage =
  | { type: 'auth'; token: string; window: WindowRole; client_id?: string }
  | { type: 'ping'; ts?: string }
  | { type: 'window.ready'; window: WindowRole }
  | { type: 'state.sync_request'; request_id?: string }
  | {
      type: 'pet.interact';
      action: PetInteractAction;
      request_id?: string;
    }
  | { type: 'bubble.action'; bubble_id: string; action_id: string; request_id?: string };

export type ServerMessage =
  | {
      type: 'auth_ok';
      protocol_version: 'm0-v1';
      connection_id: string;
      window: WindowRole;
      ts: string;
    }
  | { type: 'pong'; ts: string }
  | { type: 'error'; code: string; message: string; ts: string; request_id?: string }
  | ({ type: 'state.snapshot'; ts: string } & StateSnapshot)
  | {
      type: 'avatar.state_changed';
      state: AvatarState;
      ts: string;
      previous_state?: AvatarState;
      reason?: string;
      ttl_ms?: number | null;
    }
  | { type: 'bubble.show'; bubble: BubblePayload; ts: string }
  | {
      type: 'bubble.dismiss';
      ts: string;
      bubble_id?: string | null;
      reason?: 'user_action' | 'timeout' | 'replaced' | 'manual';
    }
  | {
      type: 'workbench.navigate';
      route: WorkbenchRoute;
      ts: string;
      highlight_id?: string | null;
    }
  | {
      type: 'pack.switched';
      pack_id: string;
      previous_pack_id?: string | null;
      ts: string;
    }
  | {
      type: 'chat.delta';
      turn_id: string;
      message_id: string;
      delta: string;
      seq: number;
      provider: ProviderKind;
      ts: string;
    }
  | {
      type: 'chat.done';
      turn_id: string;
      message_id: string;
      status: 'completed' | 'cancelled' | 'fallback' | 'error';
      full_text: string;
      provider: ProviderKind;
      fallback_reason?: string | null;
      usage?: {
        input_tokens?: number | null;
        output_tokens?: number | null;
      } | null;
      ts: string;
    }
  | {
      type: 'today.updated';
      entity: 'task' | 'time_block' | 'routine' | 'habit_ledger';
      action: 'created' | 'updated' | 'deleted' | 'checked_in';
      entity_id: string;
      date?: string | null;
      ts: string;
    }
  | {
      type: 'system.health_changed';
      status: HealthStatus;
      kill_switch_mode: KillSwitchMode;
      summary: string;
      ts: string;
    }
  | { type: 'system.shutdown'; reason: ShutdownReason; ts: string };

export interface AvatarStateAsset {
  asset: string | null;
  frames: number;
  fps: number;
  loop: boolean;
  fallback_glyph: string;
  caption?: string;
}

export interface CharacterPackManifest {
  schema_version: 1;
  id: string;
  name: string;
  display_name: string;
  version: string;
  author: string;
  license: string;
  is_sample: boolean;
  description: string;
  avatar: {
    renderer: 'css_sprite' | 'static_image' | 'live2d';
    default_state: 'idle';
    window_size: { width: number; height: number };
    fsm_states: Record<AvatarState, AvatarStateAsset>;
  };
  files?: {
    persona?: string | null;
    templates?: string | null;
    voice?: string | null;
    theme?: string | null;
  };
  theme: {
    accent_color: string;
    surface_color: string;
    text_color: string;
    bubble_border_color: string;
  };
  l0_templates?: {
    greeting?: string;
    poke?: string;
    reminder_default?: string;
    offline_fallback?: string;
  };
}

export interface PackSummary {
  id: string;
  source: 'sample' | 'user';
  is_sample: boolean;
  is_active: boolean;
  valid: boolean;
  validation_error: string | null;
  manifest: CharacterPackManifest | null;
}

export interface PackListResponse {
  active_pack_id: string;
  packs: PackSummary[];
}

export interface SetActivePackResponse {
  active_pack_id: string;
  previous_pack_id: string;
  manifest: CharacterPackManifest;
}

export interface ChatMessage {
  id: string;
  character_id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  provider: ProviderKind | null;
  llm_mode: LlmMode | null;
  input_tokens: number | null;
  output_tokens: number | null;
  created_at: string;
  updated_hlc: string;
  device_id: string;
  deleted_at: string | null;
}

export interface ChatMessagesResponse {
  character_id: string;
  messages: ChatMessage[];
  has_more: boolean;
}

export interface ChatTurnCreateRequest {
  message: string;
  request_id?: string;
  mode_override?: ChatTurnModeOverride;
}

export interface ChatTurnAccepted {
  turn_id: string;
  character_id: string;
  user_message_id: string;
  assistant_message_id: string;
  provider: ProviderKind;
  llm_mode: LlmMode;
}

export interface ChatTurnCancelResponse {
  turn_id: string;
  status: 'cancelled' | 'already_finished';
}

export interface DailyCapSummary {
  light: number;
  planning: number;
  heavy: number;
}

export interface DailyUsageSummary {
  usage_date: string;
  light_calls: number;
  planning_calls: number;
  heavy_calls: number;
  input_tokens: number;
  output_tokens: number;
}

export interface AiConfigResponse {
  primary_provider: 'antigravity';
  llm_mode: LlmMode;
  fallback_enabled: boolean;
  openai_compat_base_url: string;
  openai_compat_model: string;
  openai_compat_api_key_configured: boolean;
  agy_timeout_seconds: number;
  daily_cap: DailyCapSummary;
  today_usage: DailyUsageSummary;
}

export interface AiConfigUpdateRequest {
  fallback_enabled?: boolean;
  openai_compat_base_url?: string;
  openai_compat_model?: string;
  openai_compat_api_key?: string | null;
  agy_timeout_seconds?: number;
}

export interface TestFallbackResponse {
  ok: boolean;
  latency_ms?: number | null;
  model?: string | null;
  error_code?: string | null;
  message: string;
}

export type TodayUpdatedMessage = Extract<ServerMessage, { type: 'today.updated' }>;

export type TaskStatus = 'todo' | 'doing' | 'done' | 'cancelled';
export type TaskPriority = 1 | 2 | 3 | 4;

export interface Task {
  id: string;
  title: string;
  notes: string;
  status: TaskStatus;
  priority: TaskPriority;
  due_date: string | null;
  estimated_minutes: number | null;
  created_at: string;
  completed_at: string | null;
  updated_hlc: string;
  device_id: string;
  deleted_at: string | null;
}

export interface TaskListResponse {
  tasks: Task[];
}

export interface TaskCreateRequest {
  title: string;
  notes?: string;
  priority?: TaskPriority;
  due_date?: string | null;
  estimated_minutes?: number | null;
}

export interface TaskUpdateRequest {
  title?: string;
  notes?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  due_date?: string | null;
  estimated_minutes?: number | null;
}

export type TimeBlockStatus = 'planned' | 'active' | 'done' | 'skipped';
export type TimeBlockCategory = 'work' | 'study' | 'fitness' | 'life';

export interface TimeBlock {
  id: string;
  task_id: string | null;
  title: string;
  start_at: string;
  end_at: string;
  status: TimeBlockStatus;
  category: TimeBlockCategory;
  remote_event_id: string | null;
  last_synced_hash: string | null;
  updated_hlc: string;
  device_id: string;
  deleted_at: string | null;
}

export interface TimeBlockListResponse {
  time_blocks: TimeBlock[];
}

export interface TimeBlockCreateRequest {
  task_id?: string | null;
  title: string;
  start_at: string;
  end_at: string;
  category?: TimeBlockCategory;
}

export interface TimeBlockUpdateRequest {
  task_id?: string | null;
  title?: string;
  start_at?: string;
  end_at?: string;
  status?: TimeBlockStatus;
  category?: TimeBlockCategory;
}

export type RoutineCategory = 'water' | 'fitness' | 'study' | 'custom';

export interface Routine {
  id: string;
  slug: string;
  title: string;
  category: RoutineCategory;
  target_unit: string;
  daily_target: number;
  weekly_shields_allowed: number;
  active: boolean;
  updated_hlc: string;
  device_id: string;
  deleted_at: string | null;
}

export interface RoutineListResponse {
  routines: Routine[];
}

export interface RoutineCreateRequest {
  slug: string;
  title: string;
  category: RoutineCategory;
  target_unit: string;
  daily_target?: number;
  weekly_shields_allowed?: number;
  active?: boolean;
}

export interface RoutineUpdateRequest {
  title?: string;
  target_unit?: string;
  daily_target?: number;
  weekly_shields_allowed?: number;
  active?: boolean;
}

export type HabitEntryType = 'check_in' | 'grace_shield' | 'skip';

export interface HabitLedgerEntry {
  id: string;
  routine_id: string;
  entry_date: string;
  entry_type: HabitEntryType;
  value: number;
  note: string;
  recorded_at: string;
  updated_hlc: string;
  device_id: string;
  deleted_at: string | null;
}

export interface RoutineTodaySummary {
  routine: Routine;
  today_total: number;
  completed_today: boolean;
  streak_days: number;
  weekly_shields_used: number;
  weekly_shields_remaining: number;
  entries: HabitLedgerEntry[];
}

export interface TodayOverviewResponse {
  date: string;
  tasks: Task[];
  time_blocks: TimeBlock[];
  routines: RoutineTodaySummary[];
}

export interface HabitCheckInRequest {
  routine_id: string;
  entry_date: string;
  entry_type: HabitEntryType;
  value?: number;
  note?: string;
  client_key?: string | null;
}

export interface HabitCheckInResponse {
  entry: HabitLedgerEntry;
  today_total: number;
  streak_days: number;
  weekly_shields_used: number;
  weekly_shields_remaining: number;
}

export interface SoftDeleteResponse {
  id: string;
  deleted_at: string;
}

export type RuntimeRestartReason = 'restart' | 'safe_mode';

export interface RuntimeRestartedPayload {
  reason: RuntimeRestartReason;
}

export type SystemIssueSeverity = 'info' | 'yellow' | 'red';

export interface SystemIssueCard {
  code: string;
  severity: SystemIssueSeverity;
  title: string;
  what_happened: string;
  impact: string;
  recovery_action: string;
}

export type BackupKind = 'daily' | 'monthly' | 'manual';

export interface BackupRecord {
  id: string;
  backup_kind: BackupKind;
  file_path: string;
  size_bytes: number;
  quick_check_ok: boolean;
  db_user_version: number;
  created_at: string;
}

export interface BackupRetentionPolicy {
  daily_days: number;
  monthly_months: number;
}

export interface BackupListResponse {
  retention_policy: BackupRetentionPolicy;
  backups: BackupRecord[];
}

export interface RunBackupRequest {
  kind?: BackupKind;
}

export interface SystemStatusResponse {
  runtime_health: HealthStatus;
  kill_switch_mode: KillSwitchMode;
  safe_mode: boolean;
  llm_mode: LlmMode;
  active_provider: ProviderKind;
  active_pack_id: string;
  device_id: string;
  db_user_version: number;
  disk_free_bytes: number;
  daily_cap: DailyCapSummary;
  today_usage: DailyUsageSummary;
  last_backup: BackupRecord | null;
  issues: SystemIssueCard[];
}

export interface KillSwitchUpdateRequest {
  mode: KillSwitchMode;
}

export interface KillSwitchUpdateResponse {
  kill_switch_mode: KillSwitchMode;
  runtime_health: HealthStatus;
  updated_at: string;
}

export type SnapshotKeyMode = 'master_key' | 'passphrase';

export interface SnapshotExportRequest {
  key_mode?: SnapshotKeyMode;
  passphrase?: string | null;
  output_path?: string | null;
}

export interface SnapshotExportResponse {
  path: string;
  filename: string;
  sha256: string;
  schema_ver: number;
  key_mode: SnapshotKeyMode;
  table_counts: Record<string, number>;
  created_at: string;
}

export interface SnapshotImportRequest {
  input_path: string;
  passphrase?: string | null;
  dry_run?: boolean;
}

export interface SnapshotImportResponse {
  schema_ver: number;
  dry_run: boolean;
  applied_counts: Record<string, number>;
  skipped_older_counts: Record<string, number>;
  total_records: number;
}

export interface DiagnosticsExportResponse {
  path: string;
  size_bytes: number;
  included_files: string[];
  created_at: string;
}

const LABEL_TO_ROLE: Record<WindowLabel, WindowRole> = {
  pet_window: 'pet',
  bubble_window: 'bubble',
  workbench_window: 'workbench',
};

const ROLE_TO_LABEL: Record<WindowRole, WindowLabel> = {
  pet: 'pet_window',
  bubble: 'bubble_window',
  workbench: 'workbench_window',
};

export function labelToRole(label: string): WindowRole | null {
  return Object.prototype.hasOwnProperty.call(LABEL_TO_ROLE, label)
    ? LABEL_TO_ROLE[label as WindowLabel]
    : null;
}

export function roleToLabel(role: WindowRole): WindowLabel {
  return ROLE_TO_LABEL[role];
}
