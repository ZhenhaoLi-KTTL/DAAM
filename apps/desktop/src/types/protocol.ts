export type WindowLabel = 'pet_window' | 'bubble_window' | 'workbench_window';
export type WindowRole = 'pet' | 'bubble' | 'workbench';

export type AvatarState =
  'idle' | 'listening' | 'thinking' | 'speaking' | 'happy' | 'concerned' | 'reminding' | 'sleepy';

export type HealthStatus = 'green' | 'yellow' | 'red';
export type KillSwitchMode = 'normal' | 'dnd' | 'kill';
export type LlmMode = 'mock' | 'replay' | 'live';
export type ShutdownReason = 'app_exit' | 'restart' | 'panic';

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
}

export type ClientMessage =
  | { type: 'auth'; token: string; window: WindowRole; client_id?: string }
  | { type: 'ping'; ts?: string }
  | { type: 'window.ready'; window: WindowRole }
  | { type: 'state.sync_request'; request_id?: string }
  | {
      type: 'pet.interact';
      action: 'poke' | 'click' | 'double_click' | 'drag_start' | 'drag_end';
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
      route: 'today' | 'calendar' | 'proposals' | 'profile' | 'quota' | 'health';
      ts: string;
      highlight_id?: string | null;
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
