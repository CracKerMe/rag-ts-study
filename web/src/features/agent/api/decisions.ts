/**
 * 把 Accept / Reject 决定回灌给服务端。Reject 附带的理由会被记成长期偏好，
 * 下一轮对话自动提醒 Agent，用户不用反复说明同一个问题。
 *
 * 刻意不返回 Promise 也不抛错：决定已经在编辑器里生效了，这里失败只意味着
 * 「这一条不会被记成长期记忆」，没必要为此打断用户。
 */
export function postDecision(
  proposalId: string,
  status: 'accepted' | 'rejected',
  reason?: string,
): void {
  void fetch(`/proposals/${encodeURIComponent(proposalId)}/decision`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status, reason }),
  }).catch(() => {
    /* 见上：静默失败 */
  });
}
