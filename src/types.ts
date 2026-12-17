export interface Env {
  DB: D1Database;
  CLASSROOM: DurableObjectNamespace;
  ASSETS: Fetcher;
  SESSION_SECRET: string;
  SFU_APP_ID: string;
  SFU_APP_SECRET: string;
  EXCLUDED_IPS?: string;
}

export interface Teacher {
  id: number;
  username: string;
}

export interface Classroom {
  id: number;
  code: string;
  name: string;
  active: number;
  teacher_id: number;
}

export interface LiveBroadcast {
  broadcastId: number;
  sessionId: string;
  trackName: string;
}
