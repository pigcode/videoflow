import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { slugify, uuidv7 } from '@shared/ids';
import type {
  CanvasDocument,
  CanvasMutationOp,
  CanvasNode,
  WorkflowTemplateRecord,
} from '@shared/studio-types';
import { writeJsonAtomic } from './store';

const PortChannelSchema = z.enum(['Text', 'Image', 'Video', 'Audio']);

const WorkflowTemplateFileSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    description: z.string().default(''),
    category: z.string().default('通用'),
    aspectRatio: z.enum(['16:9', '9:16', '1:1']).optional(),
    nodes: z.array(
      z
        .object({
          id: z.string().min(1),
          kind: z.string().min(1),
          title: z.string(),
        })
        .passthrough(),
    ),
    edges: z.array(
      z.object({
        fromNodeId: z.string().min(1),
        fromChannel: PortChannelSchema,
        toNodeId: z.string().min(1),
        toChannel: PortChannelSchema,
        toPortId: z.string().optional(),
      }),
    ),
  })
  .passthrough();

async function readTemplatesFromDir(
  dir: string,
  builtIn: boolean,
): Promise<WorkflowTemplateRecord[]> {
  if (!existsSync(dir)) {
    return [];
  }
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name)
    .sort();

  const records: WorkflowTemplateRecord[] = [];
  for (const fileName of files) {
    try {
      const raw = await readFile(join(dir, fileName), 'utf8');
      const parsed = WorkflowTemplateFileSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        continue;
      }
      const data = parsed.data;
      records.push({
        id: data.id,
        name: data.name,
        description: data.description,
        category: data.category,
        ...(data.aspectRatio ? { aspectRatio: data.aspectRatio } : {}),
        builtIn,
        nodes: data.nodes as WorkflowTemplateRecord['nodes'],
        edges: data.edges,
      });
    } catch {
      // Ignore unreadable or invalid JSON template files
    }
  }
  return records;
}

export async function listWorkflowTemplates(
  resourcesDir: string,
  seriesRoot?: string | null,
): Promise<WorkflowTemplateRecord[]> {
  const builtInDir = join(resourcesDir, 'templates', 'workflows');
  const builtIns = await readTemplatesFromDir(builtInDir, true);
  if (!seriesRoot) {
    return builtIns;
  }
  const customDir = join(seriesRoot, 'library', 'templates');
  const customs = await readTemplatesFromDir(customDir, false);
  return [...builtIns, ...customs];
}

function sanitizeNodeForTemplate(
  node: CanvasNode,
): Partial<CanvasNode> & { id: string; kind: CanvasNode['kind']; title: string } {
  const clone = structuredClone(node) as Record<string, unknown>;
  delete clone.status;
  delete clone.lastJobId;
  delete clone.errorMessage;
  delete clone.stale;
  delete clone.staleReason;
  delete clone.takes;
  delete clone.selectedTakeId;
  delete clone.outputPath;
  if (clone.shotMeta && typeof clone.shotMeta === 'object') {
    delete (clone.shotMeta as Record<string, unknown>).approvedTakeId;
  }
  return clone as Partial<CanvasNode> & { id: string; kind: CanvasNode['kind']; title: string };
}

export async function saveCanvasAsTemplate(
  seriesRoot: string,
  canvas: CanvasDocument,
  opts: { name: string; description?: string; category?: string },
): Promise<WorkflowTemplateRecord> {
  const name = opts.name.trim();
  if (!name) {
    throw new Error('模板名称不能为空');
  }
  const slug = slugify(name, 'template');
  const id = `tpl-${slug}-${uuidv7().slice(-6)}`;
  const record: WorkflowTemplateRecord = {
    id,
    name,
    description: opts.description?.trim() ?? '',
    category: opts.category?.trim() || '自定义',
    builtIn: false,
    nodes: canvas.nodes.map(sanitizeNodeForTemplate),
    edges: canvas.edges.map((edge) => ({
      fromNodeId: edge.fromNodeId,
      fromChannel: edge.fromChannel,
      toNodeId: edge.toNodeId,
      toChannel: edge.toChannel,
      ...(edge.toPortId && { toPortId: edge.toPortId }),
    })),
  };
  await writeJsonAtomic(join(seriesRoot, 'library', 'templates', `${id}.json`), record);
  return record;
}

export function buildTemplateApplyOps(
  template: WorkflowTemplateRecord,
  offset?: { x: number; y: number },
): CanvasMutationOp[] {
  const dx = offset?.x ?? 0;
  const dy = offset?.y ?? 0;
  const suffix = uuidv7().replace(/-/g, '').slice(-12);
  const idMap = new Map<string, string>();
  for (const node of template.nodes) {
    idMap.set(node.id, `${node.id}-${suffix}`);
  }

  const ops: CanvasMutationOp[] = [];
  template.nodes.forEach((node, index) => {
    const cloned = structuredClone(node);
    const nextId = idMap.get(node.id)!;
    cloned.id = nextId;
    if (cloned.position) {
      cloned.position = { x: cloned.position.x + dx, y: cloned.position.y + dy };
    } else {
      cloned.position = {
        x: 120 + (index % 4) * 336 + dx,
        y: 120 + Math.floor(index / 4) * 300 + dy,
      };
    }
    if (cloned.groupId && idMap.has(cloned.groupId)) {
      cloned.groupId = idMap.get(cloned.groupId)!;
    }
    ops.push({ type: 'addNode', node: cloned });
  });

  for (const edge of template.edges) {
    const fromNodeId = idMap.get(edge.fromNodeId);
    const toNodeId = idMap.get(edge.toNodeId);
    if (!fromNodeId || !toNodeId) {
      continue;
    }
    ops.push({
      type: 'addEdge',
      edge: {
        fromNodeId,
        fromChannel: edge.fromChannel,
        toNodeId,
        toChannel: edge.toChannel,
        ...(edge.toPortId && { toPortId: edge.toPortId }),
      },
    });
  }

  return ops;
}
