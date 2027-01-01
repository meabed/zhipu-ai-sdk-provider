import {
  type LanguageModelV4Prompt,
  type SharedV4FileDataData,
  type SharedV4FileDataUrl,
  UnsupportedFunctionalityError,
} from "@ai-sdk/provider";
import { convertUint8ArrayToBase64 } from "@ai-sdk/provider-utils";
import type { ZhipuPrompt } from "./zhipu-chat-prompt";

function toFileUrl(
  file: SharedV4FileDataData | SharedV4FileDataUrl,
  mediaType: string,
): string {
  if (file.type === "url") {
    return file.originalUrl ?? file.url.toString();
  }
  return typeof file.data === "string"
    ? file.data
    : `data:${mediaType};base64,${convertUint8ArrayToBase64(file.data)}`;
}

export function convertToZhipuChatMessages(
  prompt: LanguageModelV4Prompt,
): ZhipuPrompt {
  const messages: ZhipuPrompt = [];

  for (let i = 0; i < prompt.length; i++) {
    const { role, content } = prompt[i];
    const isLastMessage = i === prompt.length - 1;

    switch (role) {
      case "system": {
        messages.push({ role: "system", content });
        break;
      }

      case "user": {
        if (content.length === 1 && content[0].type === "text") {
          messages.push({ role: "user", content: content[0].text });
          break;
        }

        // Single pass: check if all text while collecting
        let allText = true;
        for (let j = 0; j < content.length; j++) {
          if (content[j].type !== "text") {
            allText = false;
            break;
          }
        }

        if (allText) {
          let text = "";
          for (const part of content) {
            text += (part as { type: "text"; text: string }).text;
          }
          messages.push({ role: "user", content: text });
          break;
        }

        messages.push({
          role: "user",
          content: content.map((part) => {
            switch (part.type) {
              case "text": {
                return { type: "text", text: part.text };
              }
              case "file": {
                if (part.data.type === "text") {
                  return { type: "text", text: part.data.text };
                }
                if (part.data.type === "reference") {
                  throw new UnsupportedFunctionalityError({
                    functionality: "file parts with provider references",
                  });
                }
                const url = toFileUrl(part.data, part.mediaType);
                // All non-image files (PDFs, videos, documents, etc.) → file_url
                return part.mediaType.startsWith("image/")
                  ? { type: "image_url", image_url: { url } }
                  : { type: "file_url", file_url: { url } };
              }
            }
          }),
        });
        break;
      }

      case "assistant": {
        const textParts: string[] = [];
        const toolCalls: Array<{
          id: string;
          type: "function";
          function: { name: string; arguments: string };
        }> = [];

        for (const part of content) {
          switch (part.type) {
            case "text": {
              textParts.push(part.text);
              break;
            }
            case "reasoning":
            case "reasoning-file": {
              break; // ignored
            }
            case "tool-call": {
              toolCalls.push({
                id: part.toolCallId,
                type: "function",
                function: {
                  name: part.toolName,
                  arguments: JSON.stringify(part.input),
                },
              });
              break;
            }
            default: {
              const _exhaustiveCheck: never = part as never;
              throw new Error(`Unsupported part: ${_exhaustiveCheck}`);
            }
          }
        }
        messages.push({
          role: "assistant",
          content: textParts.join(""),
          prefix: isLastMessage ? true : undefined,
          tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
        });
        break;
      }

      case "tool": {
        for (const toolResponse of content) {
          if (toolResponse.type === "tool-approval-response") {
            continue; // skip approval responses, not supported by Zhipu
          }

          const output = toolResponse.output;

          let contentValue: string;
          switch (output.type) {
            case "text":
            case "error-text":
              contentValue = output.value;
              break;
            case "content":
            case "json":
            case "error-json":
              contentValue = JSON.stringify(output.value);
              break;
            case "execution-denied":
              contentValue = output.reason ?? "Execution denied";
              break;
          }

          messages.push({
            role: "tool",
            content: contentValue,
            tool_call_id: toolResponse.toolCallId,
          });
        }
        break;
      }

      default: {
        throw new Error(`Unsupported role: ${role}`);
      }
    }
  }

  return messages;
}
