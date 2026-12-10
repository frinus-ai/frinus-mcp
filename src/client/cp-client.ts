/**
 * HTTP client for the Frinus Control Plane.
 */
import axios, { AxiosInstance } from "axios";
import type {
  CpClientInterface,
  NotificationInbox,
  OwnerNotificationCreate,
} from "../types/index.js";
import { getResolvedTenantOrgId } from "./memory-client.js";
import { getResolvedClient } from "./client-info.js";

/**
 * Short timeout (ms) for the platform-notification calls. These are best-effort
 * side channels that must never slow down bootstrap/heartbeat or hold the agent
 * hostage on a slow network, so they use a much tighter deadline than the 30s
 * default of the rest of the Control Plane client.
 */
const NOTIFICATION_TIMEOUT_MS = 4000;

export class CpClient implements CpClientInterface {
  private client: AxiosInstance;

  constructor(baseURL: string, apiKey: string) {
    this.client = axios.create({
      baseURL,
      timeout: 30000,
    });

    this.client.interceptors.request.use((config) => {
      config.headers = config.headers || {};
      config.headers['X-API-Key'] = apiKey;
      const orgId = getResolvedTenantOrgId();
      if (orgId) config.headers['X-Tenant-ID'] = orgId;
      config.headers['X-Client'] = getResolvedClient();
      return config;
    });
  }

  async createUniverse(orgId: string, data: {
    name: string;
    slug: string;
    description?: string;
  }): Promise<any> {
    const response = await this.client.post(`/api/v1/orgs/${orgId}/universes`, data);
    return response.data;
  }

  async listUniverses(orgId: string): Promise<any> {
    const response = await this.client.get(`/api/v1/orgs/${orgId}/universes`);
    return response.data;
  }

  async updateUniverse(orgId: string, universeId: string, data: {
    name?: string;
    description?: string;
  }): Promise<any> {
    const response = await this.client.put(`/api/v1/orgs/${orgId}/universes/${universeId}`, data);
    return response.data;
  }

  async deleteUniverse(orgId: string, universeId: string): Promise<void> {
    await this.client.delete(`/api/v1/orgs/${orgId}/universes/${universeId}`);
  }

  // =========================================================================
  // Organization Members
  // =========================================================================

  /**
   * Invite a member to the organization by e-mail. The Control Plane enforces
   * that only an org owner may invite (403 otherwise) and rejects an attempt to
   * invite an "owner" via API key. The response MAY carry a bearer token/url —
   * callers MUST NOT surface those (AppSec veto); this client just relays the
   * raw payload and the handler is responsible for stripping them.
   */
  async inviteMember(
    orgId: string,
    data: { email: string; role: string; universe_ids: string[] },
  ): Promise<any> {
    const response = await this.client.post(
      `/api/v1/orgs/${orgId}/members/invite`,
      data,
    );
    return response.data;
  }

  async listMembers(
    orgId: string,
    opts: { limit?: number; offset?: number } = {},
  ): Promise<any> {
    const response = await this.client.get(`/api/v1/orgs/${orgId}/members`, {
      params: {
        limit: opts.limit ?? 50,
        offset: opts.offset ?? 0,
      },
    });
    return response.data;
  }

  // =========================================================================
  // Platform Notifications (short timeout, best-effort)
  // =========================================================================

  async getNotificationInbox(opts: {
    channel?: string; limit?: number; markDelivered?: boolean;
  } = {}): Promise<NotificationInbox> {
    const response = await this.client.get(`/api/v1/notifications/inbox`, {
      params: {
        channel: opts.channel ?? "mcp",
        limit: opts.limit ?? 3,
        mark_delivered: opts.markDelivered ?? false,
      },
      timeout: NOTIFICATION_TIMEOUT_MS,
    });
    return response.data;
  }

  async ackNotification(id: string): Promise<void> {
    await this.client.post(`/api/v1/notifications/${id}/ack`, undefined, {
      timeout: NOTIFICATION_TIMEOUT_MS,
    });
  }

  /**
   * Publish an organization-scoped notice (owner only). The Control Plane forces
   * scope='organization' and target_org_id to the caller's org; the owner only
   * supplies the message and optional role/user targeting. Uses the normal 30s
   * timeout: unlike the inbox poll, this is a deliberate user action.
   */
  async createOrgNotification(data: OwnerNotificationCreate): Promise<any> {
    const response = await this.client.post(`/api/v1/notifications/manage`, data);
    return response.data;
  }

  // =========================================================================
  // Credential Vault
  // =========================================================================

  async storeCredential(integrationRef: string, data: Record<string, unknown>, metadata?: Record<string, unknown>): Promise<any> {
    const response = await this.client.post(`/api/v1/credentials/${integrationRef}`, {
      data,
      metadata: metadata || {},
    });
    return response.data;
  }

  async getCredential(integrationRef: string): Promise<any> {
    const response = await this.client.get(`/api/v1/credentials/${integrationRef}`);
    return response.data;
  }

  async listCredentials(): Promise<any> {
    const response = await this.client.get(`/api/v1/credentials`);
    return response.data;
  }

  async deleteCredential(integrationRef: string): Promise<void> {
    await this.client.delete(`/api/v1/credentials/${integrationRef}`);
  }

  async listCredentialShares(integrationRef: string): Promise<any> {
    const response = await this.client.get(
      `/api/v1/credentials/${integrationRef}/shares`,
    );
    return response.data;
  }

  async shareCredential(
    integrationRef: string,
    userIdOrEmail: string,
  ): Promise<any> {
    // The API accepts either field; pick by shape so callers can pass
    // whichever they have. An email is what a human or agent usually knows.
    const body = userIdOrEmail.includes("@")
      ? { email: userIdOrEmail }
      : { user_id: userIdOrEmail };
    const response = await this.client.post(
      `/api/v1/credentials/${integrationRef}/shares`,
      body,
    );
    return response.data;
  }

  async revokeCredentialShare(
    integrationRef: string,
    granteeUserId: string,
  ): Promise<void> {
    await this.client.delete(
      `/api/v1/credentials/${integrationRef}/shares/${granteeUserId}`,
    );
  }

  // ---------------------------------------------------------------------------
  // Skill templates (marketplace) — /api/v1/skill-templates
  // ---------------------------------------------------------------------------

  async listSkillTemplates(params: {
    category?: string;
    limit?: number;
    offset?: number;
  } = {}): Promise<{ items: any[]; total: number }> {
    const response = await this.client.get(`/api/v1/skill-templates`, {
      params: { limit: params.limit ?? 200, offset: params.offset ?? 0, category: params.category },
    });
    return response.data;
  }

  async installSkillTemplate(templateId: string, slug?: string): Promise<{
    skill_id: string;
    slug: string;
    template_id: string;
  }> {
    const response = await this.client.post(
      `/api/v1/skill-templates/${templateId}/install`,
      slug ? { slug } : {},
    );
    return response.data;
  }
}
