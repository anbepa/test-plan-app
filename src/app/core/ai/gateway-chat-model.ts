import {
  BaseChatModel,
  type BaseChatModelCallOptions,
  type BindToolsInput,
} from '@langchain/core/language_models/chat_models';
import {
  AIMessage,
  type AIMessageChunk,
  type BaseMessage,
  HumanMessage,
  type InvalidToolCall,
  SystemMessage,
  type ToolCall as LcToolCall,
  ToolMessage,
} from '@langchain/core/messages';
import type { ChatResult } from '@langchain/core/outputs';
import type { Runnable } from '@langchain/core/runnables';
import type { BaseLanguageModelInput } from '@langchain/core/language_models/base';
import { ChatMessage, LlmUsage, ToolCall } from './code-agent-runner';

/**
 * Llamadas a herramientas tal como las mandó el proveedor (formato OpenAI, argumentos sin reinterpretar),
 * para reenviarlas idénticas. Va aparte de `tool_calls` (ya interpretadas) porque una respuesta cortada
 * trae argumentos JSON incompletos.
 */
export const PROVIDER_TOOL_CALLS = 'provider_tool_calls';

/** Llamada al proveedor de IA activo (DeepSeek o GitHub Models) en formato OpenAI. */
export type GatewayLlm = (
  messages: ChatMessage[],
  options: { tools: unknown[]; forceTool?: string; onText?: (text: string) => void; thinking?: boolean },
) => Promise<{ message: ChatMessage; usage?: LlmUsage; truncated?: boolean }>;

export interface GatewayCallOptions extends BaseChatModelCallOptions {
  /** Herramientas en formato OpenAI (las mismas del agente de código). */
  tools?: unknown[];
  /** Obliga al modelo a usar esta herramienta (p. ej. "answer" al agotar el presupuesto). */
  forceTool?: string;
  /** Texto de la respuesta mientras se escribe (streaming del proveedor). */
  onText?: (text: string) => void;
  /** Pide razonamiento del modelo en esta llamada (si el proveedor lo permite). */
  thinking?: boolean;
}

/**
 * Modelo de chat de LangChain sobre los proveedores que ya usa la app (proxy de DeepSeek y
 * GitHub Models): reutiliza sus reintentos, streaming, razonamiento y adaptaciones por modelo.
 * Con esto el grafo trabaja con mensajes estándar de LangChain y el modelo se puede cambiar
 * (p. ej. por ChatOpenAI) sin tocar el agente.
 */
export class GatewayChatModel extends BaseChatModel<GatewayCallOptions> {
  constructor(private readonly llm: GatewayLlm) {
    super({});
  }

  override _llmType(): string {
    return 'test-plan-gateway';
  }

  override bindTools(
    tools: BindToolsInput[],
    kwargs?: Partial<GatewayCallOptions>,
  ): Runnable<BaseLanguageModelInput, AIMessageChunk, GatewayCallOptions> {
    return this.withConfig({ ...kwargs, tools } as Partial<GatewayCallOptions>);
  }

  override async _generate(messages: BaseMessage[], options: this['ParsedCallOptions']): Promise<ChatResult> {
    const { message, usage, truncated } = await this.llm(messages.map(toChatMessage), {
      tools: options.tools ?? [],
      forceTool: options.forceTool,
      onText: options.onText,
      ...(options.thinking ? { thinking: true } : {}),
    });
    const ai = fromProviderMessage(message, usage, truncated);
    return {
      generations: [{ text: typeof ai.content === 'string' ? ai.content : '', message: ai }],
      llmOutput: { tokenUsage: usage },
    };
  }
}

/** Mensaje de LangChain → formato OpenAI que esperan los proveedores. */
export function toChatMessage(message: BaseMessage): ChatMessage {
  const content = typeof message.content === 'string' ? message.content : textOf(message.content);
  switch (message.getType()) {
    case 'system':
      return { role: 'system', content };
    case 'human':
      return { role: 'user', content };
    case 'tool':
      return { role: 'tool', tool_call_id: (message as ToolMessage).tool_call_id, content };
    default: {
      const kwargs = (message as AIMessage).additional_kwargs || {};
      const rawCalls = kwargs[PROVIDER_TOOL_CALLS] as ToolCall[] | undefined;
      const reasoning = kwargs['reasoning_content'] as string | undefined;
      return {
        role: 'assistant',
        content,
        ...(rawCalls?.length ? { tool_calls: rawCalls } : {}),
        ...(reasoning ? { reasoning_content: reasoning } : {}),
      };
    }
  }
}

/** Formato OpenAI → mensaje de LangChain (para armar el estado inicial y compactar). */
export function fromChatMessage(message: ChatMessage): BaseMessage {
  const content = message.content ?? '';
  switch (message.role) {
    case 'system':
      return new SystemMessage(content);
    case 'user':
      return new HumanMessage(content);
    case 'tool':
      return new ToolMessage({ content, tool_call_id: message.tool_call_id || '' });
    default:
      return assistantMessage(message);
  }
}

/** Respuesta del proveedor → AIMessage con llamadas a herramientas, uso de tokens, si se cortó y si razonó. */
export function fromProviderMessage(message: ChatMessage, usage?: LlmUsage, truncated?: boolean): AIMessage {
  const ai = assistantMessage(message);
  const cached = usage?.prompt_cache_hit_tokens ?? usage?.prompt_tokens_details?.cached_tokens ?? 0;
  if (usage) {
    ai.usage_metadata = {
      input_tokens: usage.prompt_tokens || 0,
      output_tokens: usage.completion_tokens || 0,
      total_tokens: (usage.prompt_tokens || 0) + (usage.completion_tokens || 0),
      input_token_details: { cache_read: cached },
    };
  }
  ai.response_metadata = {
    ...ai.response_metadata,
    finish_reason: truncated ? 'length' : 'stop',
    // DeepSeek devuelve lo que pensó; Copilot, el nivel que aplicó.
    reasoned: !!(message.reasoning_content || usage?.reasoning_effort),
    ...(usage?.auto_model ? { auto_model: usage.auto_model } : {}),
  };
  return ai;
}

function assistantMessage(message: ChatMessage): AIMessage {
  const rawCalls = (message.tool_calls || []).filter((call) => call?.function?.name);
  const toolCalls: LcToolCall[] = [];
  const invalid: InvalidToolCall[] = [];
  for (const call of rawCalls) {
    try {
      toolCalls.push({
        id: call.id,
        name: call.function.name,
        args: JSON.parse(call.function.arguments || '{}'),
        type: 'tool_call',
      });
    } catch {
      invalid.push({
        id: call.id,
        name: call.function.name,
        args: call.function.arguments,
        error: 'JSON inválido',
        type: 'invalid_tool_call',
      });
    }
  }
  return new AIMessage({
    content: message.content ?? '',
    // Se conservan las llamadas tal como llegaron (argumentos sin reinterpretar) para reenviarlas igual.
    additional_kwargs: {
      ...(rawCalls.length ? { [PROVIDER_TOOL_CALLS]: rawCalls } : {}),
      ...(message.reasoning_content ? { reasoning_content: message.reasoning_content } : {}),
    },
    tool_calls: toolCalls,
    invalid_tool_calls: invalid,
  });
}

function textOf(content: unknown): string {
  if (!Array.isArray(content)) return String(content ?? '');
  return content.map((part) => (typeof part === 'string' ? part : (part as { text?: string })?.text || '')).join('');
}
