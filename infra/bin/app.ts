#!/usr/bin/env node
import { App } from "aws-cdk-lib";
import { EvalStack } from "../lib/eval-stack.js";

const app = new App();

new EvalStack(app, "AgentEvalsStack", {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION ?? "us-east-1",
  },
  description: "Runs the agent-evals suite on Fargate against Bedrock in this account",
});
