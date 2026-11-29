import { ApiError, type request } from "../src/shared/api";
import { canManageKnowledge, type StaffIdentity } from "../src/shared/navigation";
import type { AdvisorConversation, AdvisorMessage, AdvisorResult } from "../src/features/operations/AdvisorPage";
import type { KnowledgeChunk, KnowledgeDocument } from "../src/features/operations/KnowledgePage";
import { sampleTime } from "./sampleWorkspace";

type FileRecord = KnowledgeDocument & { chunks: KnowledgeChunk[] };
type Chat = AdvisorConversation & { owner: string; messages: AdvisorMessage[] };
type WireSummary = { periods: AdvisorResult["periods"]; tables?: AdvisorResult["tables"] };
const root = "/advisor";
const topic = [
  ["预约管理制度", "预约管理制度.pdf", "RULES", "患者原因普通取消", "满 24 小时全退，满 2 小时且不足 24 小时退半。", "page"],
  ["经营指标说明", "经营指标说明.docx", "METRICS", "预约履约与取消率", "患者主动取消率与实际就诊率使用相同分母，诊所原因取消单列。", ""],
  ["预约与经营复盘流程", "预约与经营复盘流程.pptx", "WORKFLOW", "门店履约复盘", "先核对期间与共享分母，再比较分类数量和比例。", "slide"],
] as const;

export function createSampleAdvisor() {
  const documents: FileRecord[] = topic.map(([title, filename, category, heading, text, kind], i) => ({
    id: "sample-document-" + i, document_group: "sample-group-" + i, version: 1,
    title, filename, category, clinic_ids: [], version_note: "课程演示", status: "READY",
    progress: 100, size: 84000 - i * 24000, error: "", chunk_count: 1, is_current: true,
    created_at: sampleTime, changed_at: sampleTime,
    chunks: [{ id: i + 1, text, heading, location_kind: kind, location_number: kind ? 1 : null }],
  }));
  const chats: Chat[] = [];
  let nextChunk = documents.length;
  let nextMessage = 0;

  function fail(status: number, message: string): never {
    throw new ApiError(status, { code: status === 403 ? "PERMISSION_DENIED" : "NOT_FOUND", message });
  }

  return async (url: string, details: Parameters<typeof request>[1], identity: StaffIdentity, transport: typeof request) => {
    const [route, query] = url.split("?");
    const method = details?.method ?? "GET";
    const [, , section, id, action] = route.split("/");
    const parameters = new URLSearchParams(query);
    if (section === "knowledge") {
      if (id === "chunks") {
        const document = documents.find(row => row.is_current && row.chunks.some(chunk => chunk.id === Number(action)));
        const chunk = document?.chunks.find(row => row.id === Number(action));
        if (!document || !chunk) fail(404, "该演示来源已下线。");
        return { ...chunk, summary: chunk.text, title: document.title, filename: document.filename, version: "V" + document.version };
      }
      if (!canManageKnowledge(identity)) fail(403, "知识库由总部员工维护。");
      const documentId = action;
      const record = documents.find(row => row.id === documentId);
      const extension = route.split("/")[5];
      if (method === "GET" && !documentId) return {
        overview: { total: documents.length, ready: documents.filter(row => row.status === "READY").length, processing: 0,
                    failed: documents.filter(row => row.status === "FAILED").length },
        clinic_options: identity.clinics.map(row => ({ id: Number(row.clinic_id), name: row.name })),
        can_share_all: true, page: 1, page_size: 24, documents,
      };
      if (method === "POST" && details?.body instanceof FormData) {
        const file = details.body.get("file");
        if (!(file instanceof File)) fail(404, "请选择样例文件。");
        const uploaded = topic.find(item => file.name === item[1] || file.name === "预约管理制度-V2.pdf" && item[2] === "RULES");
        const text = uploaded?.[4] ?? (/\.(txt|md)$/i.test(file.name) ? await file.text() : "");
        const chunk: KnowledgeChunk = { id: ++nextChunk, text: text.slice(0, 430), heading: uploaded?.[3] ?? "",
                                        location_kind: uploaded?.[5] ?? "", location_number: uploaded?.[5] ? 1 : null };
        const isVersion = extension === "versions" && record;
        const time = new Date().toISOString();
        const row: FileRecord = {
          id: "sample-document-" + crypto.randomUUID(), document_group: isVersion ? record.document_group : crypto.randomUUID(),
          version: isVersion ? record.version + 1 : 1, filename: file.name, title: String(details.body.get("title") || file.name),
          category: String(details.body.get("category")) as FileRecord["category"],
          clinic_ids: JSON.parse(String(details.body.get("clinic_ids") || "[]")), version_note: String(details.body.get("version_note") ?? ""),
          status: text ? "READY" : "FAILED", is_current: Boolean(text), chunk_count: text ? 1 : 0, chunks: text ? [chunk] : [],
          progress: text ? 100 : 0, size: file.size, error: text ? "" : "此文件需要在本机网站解析。可在演示中上传 TXT、MD 或随附样例。",
          created_at: time, changed_at: time,
        };
        if (isVersion && text) Object.assign(record, { status: "DISABLED", is_current: false, changed_at: time });
        documents.unshift(row);
        details.onUploadProgress?.(100);
        return row;
      }
      if (!record) fail(404, "找不到演示文件。");
      if (method === "DELETE") { documents.splice(documents.indexOf(record), 1); return undefined; }
      if (method === "PATCH") Object.assign(record, details?.body, { changed_at: new Date().toISOString() });
      if (extension === "disable") Object.assign(record, { status: "DISABLED", is_current: false, changed_at: new Date().toISOString() });
      if (extension === "reparse" && record.chunks.length) {
        for (const version of documents.filter(item => item.document_group === record.document_group && item.id !== record.id)) {
          Object.assign(version, { status: "DISABLED", is_current: false });
        }
        Object.assign(record, { status: "READY", is_current: true, changed_at: new Date().toISOString() });
      }
      return { ...record, chunk_page: 1, chunk_page_size: 24 };
    }
    if (section !== "conversations" || !url.startsWith(root)) return undefined;
    if (!id) {
      if (method === "GET") return { conversations: chats.filter(chat => chat.owner === identity.account_id), has_more: false };
      const chat = { id: crypto.randomUUID(), owner: identity.account_id, title: "新对话", messages: [],
                     created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
      chats.unshift(chat);
      return chat;
    }
    const chat = chats.find(row => row.id === id && row.owner === identity.account_id);
    if (!chat) fail(404, "找不到此演示对话。");
    if (method === "DELETE") { chats.splice(chats.indexOf(chat), 1); return undefined; }
    if (method === "GET") return { ...chat, has_older: false };
    const question = (details?.body as { question: string }).question;
    const time = new Date().toISOString();
    if (!chat.messages.length) chat.title = question.slice(0, 48);
    chat.messages.push({ id: ++nextMessage, content: question, role: "user", status: "READY", created_at: time });
    chat.updated_at = time;
    const result: Partial<AdvisorResult> = { mode: "sample" };
    const doc = documents.find(row => row.is_current && row.category === "RULES" && row.clinic_ids.length === 0 && row.chunks.length);
    if (doc) {
      const chunk = doc.chunks[0];
      result.sources = [{ ...chunk, id: "kb-" + chunk.id, summary: chunk.text, title: doc.title, filename: doc.filename,
                          reference: "/advisor/knowledge/chunks/" + chunk.id }];
    }
    let answer = "### 经营建议\n先按同一期间核对到诊、患者取消、爽约和未处置数量。患者原因取消符合退半档时，按制度和支付回执办理。";
    if (identity.capabilities.includes("HQ_OPERATIONS_QUERY") && /利润|成本|收入|对比/.test(question)) {
      const options = await transport<{ suggestions: { selection: Record<string, unknown> }[] }>("/reports/operations/assistant/suggestions");
      if (options.suggestions[0]) {
        const summary = await transport<WireSummary>("/reports/operations/assistant/analysis", {
          method: "POST", body: { ...options.suggestions[0].selection, metric: "business_change" },
          actionKey: crypto.randomUUID(),
        });
        result.periods = summary.periods;
        result.tables = summary.tables;
        answer = "### 经营变化\n演示使用下方的合成报表。请先核对统计期间，再比较两期收入、耗材、费用和利润。";
      }
    }
    const message: AdvisorMessage = { id: ++nextMessage, role: "assistant", content: answer, result, status: "READY", created_at: time };
    details?.onStreamEvent?.({ type: "delta", text: answer });
    chat.messages.push(message);
    return message;
  };
}
