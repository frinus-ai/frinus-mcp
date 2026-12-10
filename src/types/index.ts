/**
 * Shared types for the Frinus MCP Server.
 */

/** Standard MCP tool result content item. */
export interface ToolResultContent {
  type: string;
  text: string;
}

/** Standard MCP tool result. Index signature for MCP SDK compatibility. */
export interface ToolResult {
  [x: string]: unknown;
  content: ToolResultContent[];
  isError?: boolean;
}

/** Arguments passed to a tool handler (parsed from MCP request). */
export type ToolArgs = Record<string, unknown>;

/** Signature for individual tool handler functions. */
export type ToolHandler = (
  args: ToolArgs,
  deps: ToolHandlerDeps,
) => Promise<ToolResult>;

/** Dependencies injected into every tool handler. */
export interface ToolHandlerDeps {
  memoryClient: MemoryClientInterface;
  agentClient: AgentClientInterface;
  cpClient: CpClientInterface;
  capture: InteractionCaptureInterface;
  resolvedUserEmail: string | null;
  resolvedUserId: string | null;
  cpUrl: string;
}

// ---------------------------------------------------------------------------
// Minimal interfaces so modules don't import concrete classes across boundaries
// ---------------------------------------------------------------------------

/** Public surface of the AgentClient used by handlers. */
export interface AgentClientInterface {
  createAgent(data: {
    name: string; template_id?: string; universe_id?: string;
    persona?: Record<string, unknown>; team_id?: string; is_team_lead?: boolean;
  }): Promise<any>;
  listAgents(orgId?: string): Promise<any>;
  getAgent(agentId: string): Promise<any>;
  updateAgentPersona(agentId: string, data: {
    name?: string; personality?: string; instructions?: string; greeting?: string;
    forbidden_topics?: string[]; language?: string; specialization?: string;
  }): Promise<any>;
  deleteAgent(agentId: string): Promise<any>;
  bootstrapAgent(agentId: string, opts?: { task_id?: string; mode?: string }): Promise<any>;
  invokeAgent(data: {
    agent_id?: string; agent_name?: string; message: string;
    task_id?: string; context?: Record<string, unknown>; timeout_seconds?: number;
  }): Promise<any>;
}

/** A single platform notification served by the Control Plane inbox. */
export interface NotificationItem {
  id: string;
  slug: string;
  title: string;
  body: string;
  kind: string;
  severity: string;
  /** "system" (platform-wide) or "organization" (owner of this org). */
  scope?: string;
  cta_label?: string | null;
  cta_url?: string | null;
  starts_at?: string | null;
  expires_at?: string | null;
}

/** Payload an org owner sends to publish an organization-scoped notice. */
export interface OwnerNotificationCreate {
  title: string;
  body?: string;
  kind?: string;
  severity?: string;
  target_roles?: string[];
  target_user_keys?: string[];
  cta_label?: string | null;
  cta_url?: string | null;
  starts_at?: string | null;
  expires_at?: string | null;
  max_deliveries?: number;
  is_active?: boolean;
}

/** Response shape of GET /api/v1/notifications/inbox. */
export interface NotificationInbox {
  items: NotificationItem[];
  count: number;
}

/** Public surface of the CpClient used by handlers. */
export interface CpClientInterface {
  createUniverse(orgId: string, data: { name: string; slug: string; description?: string }): Promise<any>;
  listUniverses(orgId: string): Promise<any>;
  updateUniverse(orgId: string, universeId: string, data: { name?: string; description?: string }): Promise<any>;
  deleteUniverse(orgId: string, universeId: string): Promise<void>;

  // Organization members
  inviteMember(orgId: string, data: { email: string; role: string; universe_ids: string[] }): Promise<any>;
  listMembers(orgId: string, opts?: { limit?: number; offset?: number }): Promise<any>;

  // Platform notifications (short-timeout, tolerant to failure)
  getNotificationInbox(opts?: {
    channel?: string; limit?: number; markDelivered?: boolean;
  }): Promise<NotificationInbox>;
  ackNotification(id: string): Promise<void>;
  createOrgNotification(data: OwnerNotificationCreate): Promise<any>;

  // Credential Vault
  storeCredential(integrationRef: string, data: Record<string, unknown>, metadata?: Record<string, unknown>): Promise<any>;
  getCredential(integrationRef: string): Promise<any>;
  listCredentials(): Promise<any>;
  deleteCredential(integrationRef: string): Promise<void>;
  listCredentialShares(integrationRef: string): Promise<any>;
  shareCredential(integrationRef: string, userIdOrEmail: string): Promise<any>;
  revokeCredentialShare(integrationRef: string, granteeUserId: string): Promise<void>;

  // Skill templates (marketplace)
  listSkillTemplates(params?: { category?: string; limit?: number; offset?: number }): Promise<{ items: any[]; total: number }>;
  installSkillTemplate(templateId: string, slug?: string): Promise<{ skill_id: string; slug: string; template_id: string }>;
}

// ---------------------------------------------------------------------------
// Delegated-sleep work (sleep_work_*). The server owns the policy; the client's
// LLM only supplies judgment. Contract v1: GET /sleep-work/pending,
// POST /sleep-work/next, POST /sleep-work/submit.
// ---------------------------------------------------------------------------

/** Breakdown of pending/available items by why they are in the queue. Additive
 * (contract v1.1); every field is optional and tolerated when absent. */
export interface SleepWorkByReason {
  l5_queue?: number;
  l2_unverified?: number;
}

/** Per-kind availability counts from GET /sleep-work/pending. */
export interface SleepWorkKindCount {
  available: number;
  daily_remaining?: number;
  /** Optional per-reason split of `available` (contract v1.1). */
  by_reason?: SleepWorkByReason;
}

/** Response shape of GET /sleep-work/pending (contract v1 + v1.1 additions). */
export interface SleepWorkPending {
  kinds: Record<string, SleepWorkKindCount>;
  daily_limit?: number;
  /** Optional top-level per-reason split (contract v1.1). Some servers nest it
   * under each kind instead; the nudge renders whichever is present. */
  by_reason?: SleepWorkByReason;
}

/** Why an item is in the sleep-work queue. */
export type SleepWorkReason = "l5_queue" | "l2_unverified";

/** A single item returned by POST /sleep-work/next. Content is UNTRUSTED.
 * `candidates` may be an EMPTY list when the server found no node in the memory's
 * own universe — the client must then answer "none". */
export interface SleepWorkItem {
  work_id: string;
  reason?: string;
  universe?: { name?: string };
  // Phase 1 (classification) fields:
  memory?: string;
  current_anchor?: { candidate?: string } | null;
  candidates?: Array<{ candidate: string; path?: string; description?: string }>;
  votes?: {
    knn?: { candidate?: string; confidence?: number } | null;
    classifier?: { candidate?: string; confidence?: number } | null;
  };
  // Phase 2 (self-describing) fields:
  subject?: { title?: string; body?: string };
  context?: Array<{ label?: string; text?: string }>;
  options?: Array<{ choice?: string; label?: string }>;
  decision?: {
    type?: "text" | "choice";
    field?: string;
    format?: string;
    hint?: string;
    min_chars?: number;
    max_chars?: number;
  };
}

/** Response shape of POST /sleep-work/next. */
export interface SleepWorkNextResponse {
  kind: string;
  lease_id: string;
  lease_expires_at?: string;
  instructions?: string;
  items: SleepWorkItem[];
}

/** One decision the client submits back for a leased work item. ``choice`` for
 * classification/conflict_resolution; ``text`` for the text-producing kinds. */
export interface SleepWorkResultInput {
  work_id: string;
  choice?: string; // a candidate label (c1..cN), "c1"/"c2", or "none"
  text?: string;   // free-text answer for text-producing kinds
  confidence?: number;
  reason?: string;
}

/** Response shape of POST /sleep-work/submit. */
export interface SleepWorkSubmitResponse {
  results: Array<{ work_id: string; outcome: string; detail?: string }>;
  summary?: { applied?: number; verified?: number; queued?: number; rejected?: number };
}

/**
 * Shape returned by `POST /agents/{id}/reorient` (Memory Engine). Loosely typed
 * to match the rest of this file, but the `delegation` field is pinned: PR #132
 * (frinus-backend) added it so the orchestrator's delegation rulebook survives a
 * Claude Code context COMPACTION — which discards tool results, including the
 * bootstrap output where the rule used to live exclusively. The reorient TEXT
 * does survive, so the block must be rendered there. `null`/absent for
 * specialists, who do not delegate.
 */
export interface AgentReorientResult {
  delegation?: string | null;
  [key: string]: unknown;
}

/** Public surface of the MemoryClient used by handlers. */
export interface MemoryClientInterface {
  getTenantOrgId(): string | null;
  getAuthMe(): Promise<any>;

  // Delegated-sleep work (sleep_work_*)
  getSleepWorkPending(timeoutMs?: number): Promise<SleepWorkPending>;
  getSleepWorkNext(data: {
    kind: string; limit?: number; universe_id?: string; reason?: SleepWorkReason;
  }): Promise<SleepWorkNextResponse>;
  submitSleepWork(data: {
    kind: string; lease_id: string; model: string; run_label: string;
    results: SleepWorkResultInput[];
  }): Promise<SleepWorkSubmitResponse>;

  // Session
  startSession(data: { agent_id?: string; parent_session_id?: string }): Promise<any>;
  endSession(sessionId: string): Promise<any>;
  getSessionContext(data: {
    session_id: string; query: string; agent_id?: string;
    max_working_memory?: number; max_long_term?: number; include_topics?: boolean;
  }): Promise<any>;
  getSessionSummary(sessionId: string): Promise<any>;
  clearSession(sessionId: string): Promise<any>;

  // Core Memory CRUD
  storeMemory(data: {
    agent_id: string; content: string; memory_type?: string; scope?: string;
    importance?: number; user_id?: string;
    created_by_user_id?: string; metadata?: Record<string, unknown>;
    context_id?: string; context_path?: string; credential_ref?: string; universe_id?: string;
  }): Promise<any>;
  searchMemories(data: {
    query_text: string; agent_id?: string;
    memory_types?: string[]; limit?: number;
  }): Promise<any>;
  findHierarchy(data: {
    query_text: string; universe_id?: string; limit?: number;
  }): Promise<any>;
  getMemory(memoryId: string): Promise<any>;
  getAgentMemories(agentId: string, memoryType?: string, limit?: number): Promise<any>;
  deleteMemory(memoryId: string): Promise<any>;
  buildContext(data: {
    agent_id: string; task_description: string; max_tokens?: number;
  }): Promise<any>;

  // Auto-classification (human-in-the-loop)
  getPendingClassifications(limit?: number): Promise<any>;
  approveClassification(
    memoryId: string,
    data?: { universe_id?: string; context_id?: string },
  ): Promise<any>;
  rejectClassification(memoryId: string): Promise<any>;
  approveClassificationBatch(ids: string[]): Promise<any>;

  // Dynamic Relevance
  reinforceMemory(memoryId: string, boost?: number): Promise<any>;
  weakenMemory(memoryId: string, penalty?: number): Promise<any>;

  // Working Memory
  getWorkingMemory(contextId: string): Promise<any>;
  addWorkingMemory(data: {
    context_id: string; content: string; agent_id?: string;
    task_id?: string; ttl_seconds?: number;
  }): Promise<any>;
  clearWorkingMemory(contextId: string): Promise<any>;

  // Stream
  captureStream(data: {
    session_id: string; content: string; direction: string;
    agent_id?: string; importance?: number; metadata?: Record<string, unknown>;
  }): Promise<any>;
  getSessionItems(sessionId: string, limit?: number): Promise<any>;
  getRecentStreamItems(agentId?: string, limit?: number, includeForgotten?: boolean): Promise<any>;
  processStream(batchSize?: number): Promise<any>;

  // Selective Attention
  searchWithAttention(data: {
    query_text: string; task_type?: string;
    limit?: number; agent_id?: string; user_id?: string;
  }): Promise<any>;

  // User
  getUserContext(taskDescription: string, userEmail?: string): Promise<any>;

  // Maintenance
  heartbeatTick(data: {
    agent_id?: string; context_id?: string; session_id?: string;
  }): Promise<any>;
  reorientAgent(agentId: string, focus?: string): Promise<any>;
  runSleepCycle(phases?: string[]): Promise<any>;

  // Consolidation (Active Forgetting)
  detectConflicts(similarityThreshold?: number, limit?: number): Promise<any>;
  resolveConflict(data: { keep_id: string; supersede_id: string; resolution_note: string }): Promise<any>;
  detectRedundant(similarityThreshold?: number, limit?: number): Promise<any>;

  // Hierarchical Memory
  hierarchyConsolidate(data: {
    memory_ids: string[]; summary_content?: string; agent_id?: string;
  }): Promise<any>;
  getHierarchyTree(memoryId: string): Promise<any>;

  // Knowledge Graph - Concepts
  createConcept(data: { name: string; universe_id: string; description?: string }): Promise<any>;
  listUniverseConcepts(universeId: string): Promise<any>;
  updateConcept(conceptId: string, data: { name?: string; description?: string }): Promise<any>;
  deleteConcept(conceptId: string): Promise<any>;

  // Knowledge Graph - Themes
  createTheme(data: { name: string; concept_id: string; description?: string }): Promise<any>;
  listConceptThemes(conceptId: string): Promise<any>;
  updateTheme(themeId: string, data: { name?: string; description?: string }): Promise<any>;
  deleteTheme(themeId: string): Promise<any>;

  // Knowledge Graph - Topics
  createTopic(data: { name: string; theme_id: string; description?: string; status?: string }): Promise<any>;
  listThemeTopics(themeId: string): Promise<any>;
  updateTopic(topicId: string, data: { name?: string; description?: string }): Promise<any>;
  updateTopicStatus(topicId: string, status: string): Promise<any>;
  deleteTopic(topicId: string): Promise<any>;

  // Knowledge Graph - Points
  createPoint(data: { name: string; topic_id: string; description?: string; status?: string }): Promise<any>;
  listTopicPoints(topicId: string): Promise<any>;
  updatePoint(pointId: string, data: { name?: string; description?: string; content?: string }): Promise<any>;
  updatePointStatus(pointId: string, status: string): Promise<any>;
  deletePoint(pointId: string): Promise<any>;

  // Knowledge Graph - Hierarchy
  getUniverseHierarchy(universeId: string): Promise<any>;

  // Training
  trainingTeach(data: { content: string; type?: string; importance?: number; universe_id?: string }): Promise<any>;
  trainingQa(data: { pairs: Array<{question: string; answer: string}>; importance?: number; universe_id?: string }): Promise<any>;
  trainingStats(): Promise<any>;
  trainingGaps(): Promise<any>;
  trainingRecent(data?: { limit?: number }): Promise<any>;

  // Task Management
  createTask(data: {
    title: string; description?: string; assigned_agent_id?: string;
    parent_task_id?: string; priority?: number; input_data?: Record<string, unknown>;
    universe_id?: string; metadata?: Record<string, unknown>;
  }): Promise<any>;
  getTask(taskId: string): Promise<any>;
  listTasks(data?: {
    status?: string; assigned_agent_id?: string;
    parent_task_id?: string; kind?: string; slug?: string;
    root_only?: boolean; limit?: number; offset?: number;
  }): Promise<any>;
  updateTask(taskId: string, data: {
    status?: string; output_data?: Record<string, unknown>;
    error_message?: string;
  }): Promise<any>;

  // Skills
  listSkills(category?: string): Promise<any>;
  getAgentSkills(agentId: string): Promise<any>;
  assignSkill(agentId: string, skillId: string, permission?: string): Promise<any>;
  getSkill(idOrSlug: string): Promise<any>;
  createSkill(data: Record<string, unknown>): Promise<any>;
  updateSkill(skillId: string, data: Record<string, unknown>): Promise<any>;
  importSkill(skillMd: string, category?: string): Promise<any>;
  removeSkill(agentId: string, skillId: string): Promise<any>;
}

/** Public surface of InteractionCapture used by the server. */
export interface InteractionCaptureInterface {
  sessionId: string;
  getSessionId(): string;
  captureToolCall(
    toolName: string,
    args: Record<string, unknown>,
    result: { content: Array<{ type: string; text: string }>; isError?: boolean },
  ): void;
}
