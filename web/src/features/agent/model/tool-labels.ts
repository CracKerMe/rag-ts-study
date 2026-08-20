/** Agent 工具名 -> 展示用中文标签；服务端 src/agent/tools.ts 新增工具时同步这里 */
export const TOOL_LABELS: Record<string, string> = {
  read_blocks: '读取文档',
  find_in_document: '定位内容',
  search_knowledge: '检索知识库',
  set_plan: '制定计划',
  remember_preference: '记住偏好',
  propose_replace: '提出修改',
  propose_insert: '提出新增',
  propose_delete: '提出删除',
};
