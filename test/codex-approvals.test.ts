import { it, expect } from 'vitest';
import { CodexApprovalRelay } from '../src/main/director/codex-approvals';

const request = {
  id: 4,
  method: 'mcpServer/elicitation/request',
  params: {
    threadId: 't',
    turnId: 'v',
    mode: 'form',
    serverName: 'videoflow-studio',
    message: 'Confirm call',
    requestedSchema: { type: 'object', properties: {} },
    _meta: {
      codex_approval_kind: 'mcp_tool_call',
      tool_name: 'studio_edit_storyboard',
      tool_params: { ops: [{ type: 'addNode', node: { title: '纸船', kind: 'Video' } }] },
    },
  },
};
it('经现有原生审批通道转送 Codex 内置工作室请求，接受仅对应当前请求', () => {
  const relay = new CodexApprovalRelay();
  const msg = JSON.parse(relay.toAgent(JSON.stringify(request)));
  expect(msg.method).toBe('item/commandExecution/requestApproval');
  expect(msg.params.command).toContain('纸船');
  expect(msg.params.videoflowTool).toBe('studio_edit_storyboard');
  const ordinary = JSON.stringify({ id: 9, result: { decision: 'accept' } });
  expect(relay.toCodex(ordinary)).toBe(ordinary);
  const response = JSON.stringify({ id: 4, result: { decision: 'accept' } });
  expect(JSON.parse(relay.toCodex(response))).toEqual({ id: 4, result: { action: 'accept', content: {} } });
  expect(relay.toCodex(response)).toBe(response);
});
it('取消、异常、会话级放行均不授予当前请求。外部服务和普通表单原样转发', () => {
  const relay = new CodexApprovalRelay();
  for (const params of [
    { serverName: 'third-party' },
    { mode: 'url' },
    { requestedSchema: { properties: { key: { type: 'string' } } } },
    { _meta: {} },
  ]) {
    const str = JSON.stringify({ ...request, params: { ...request.params, ...params } });
    expect(relay.toAgent(str)).toBe(str);
  }
  for (const result of [{ decision: 'decline' }, { decision: 'acceptForSession' }, undefined]) {
    relay.toAgent(JSON.stringify(request));
    expect(JSON.parse(relay.toCodex(JSON.stringify({ id: 4, result })))).toEqual({
      id: 4,
      result: { action: 'decline', content: null },
    });
  }
});
