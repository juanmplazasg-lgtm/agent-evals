import Anthropic from "@anthropic-ai/sdk";
import { AnthropicBedrock } from "@anthropic-ai/bedrock-sdk";

/**
 * The whole point of this file.
 *
 * The same agent runs against the Anthropic API or against AWS Bedrock.
 * Enterprises in regulated sectors cannot send customer data to a third-party
 * endpoint, so the model call has to stay inside their own cloud account.
 * Swapping the client is the entire migration: the message API is identical.
 *
 *   MODEL_PROVIDER=anthropic   -> api.anthropic.com, ANTHROPIC_API_KEY
 *   MODEL_PROVIDER=bedrock     -> your AWS account, IAM credentials, no API key
 */
export type Provider = "anthropic" | "bedrock";

export const PROVIDER: Provider =
  (process.env.MODEL_PROVIDER as Provider) ?? "anthropic";

/** Model ids differ between the two surfaces. Keep the mapping in one place. */
const MODELS: Record<Provider, string> = {
  anthropic: process.env.MODEL_ID ?? "claude-sonnet-5",
  bedrock: process.env.MODEL_ID ?? "global.anthropic.claude-sonnet-4-6",
};

export const MODEL = MODELS[PROVIDER];

export const client =
  PROVIDER === "bedrock"
    ? new AnthropicBedrock({ awsRegion: process.env.AWS_REGION ?? "us-east-1" })
    : new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
