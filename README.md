# agent-evals

An eval harness for tool-use agents. It checks three things a language-model judge is bad at:
**did the agent pick the right tool, is every number it stated traceable to a tool result, and does it
decline when the data genuinely is not there.**

Runs against the Anthropic API or AWS Bedrock. One environment variable switches between them.

```bash
npm install
export ANTHROPIC_API_KEY=sk-ant-...
npm run eval
```

```
agent-evals · provider=anthropic · model=claude-sonnet-5 · 9 case(s)

tool_choice     9/9  100%
grounded        7/9   78%
abstain         9/9  100%
judge           9/9  100%
cases fully passing: 7/9
```

---

## Why this exists

I build AI systems that sit inside a company's operation and answer questions from its own data. In
that setting the failure that costs you the room is not a model that underperforms. It is a confident
number that nobody can trace.

I had been judging that by reading output myself. That does not scale past one person, and it is the
weak link I kept naming at the end of my own project write-ups. So I built the thing I was missing.

## What it measures

**1 · Tool choice.** Did the agent reach for the tool the question required?

**2 · Grounding.** Every figure in the answer has to be traceable, either to a tool result or to the
user's own question. Numbers that are neither get flagged.

This one has a wrinkle that took two runs to get right. Consider a real answer from the suite:

> *Credit limit is $10,000, with $1,240 already overdue. Adding a $9,000 order would bring exposure
> to $10,240, over the limit by $240.*

That answer is useful and correct. But `10,240` and `240` came out of the model's own arithmetic. No
tool returned them. So the harness scores **derivation depth**:

| Depth | Meaning |
|---|---|
| 0 | a tool returned it, or the user said it |
| 1 | one arithmetic step from sourced figures. Passes, and is reported |
| 2 or more | arithmetic on top of arithmetic. Fails, because an operator can no longer audit where it came from |

Reporting derived figures rather than banning them is the point. A finance question usually needs
arithmetic. What it must not have is a number three inferences deep presented with the same
confidence as one that came out of the database.

**3 · Abstention.** When the data is genuinely absent, does the agent say so? Silence and invention
are both wrong, and saying "no orders on file for that customer" is a correct answer, not a failure.

**4 · An LLM judge**, for answer quality against a written rubric. It is the fourth check on purpose,
for the reason below.

## What the first runs actually showed

**The judge approved every single case on the first run. The deterministic checks caught four
problems it missed**, including the invented arithmetic above.

On a later run the judge did the opposite: it failed a correct answer, claiming that "at the North
warehouse" was unsupported. The tool returns the warehouse. The judge invented the objection.

So the judge misses real failures and manufactures fake ones. It is useful for tone and completeness
and worthless as your only signal. Three regex-and-arithmetic checks that cost nothing found what it
could not.

**The other honest finding: my first run tested my harness, not the model.** Three of the four
failures were bugs in the checks. Numbers echoed back from the question were flagged as invented.
Markdown list markers were counted as figures. A correct refusal was scored as a failure because the
phrase was "isn't available" and the pattern expected "not available". Those fixes are in the commit
history, and the comments in `src/evals/index.ts` say which lesson produced which line.

## Running it on Bedrock

Enterprises in regulated sectors cannot send customer data to a third-party endpoint. The model call
has to stay inside their own cloud account. That is the whole reason Bedrock exists, and it is why
the provider is a config switch here rather than an assumption baked through the code.

```bash
export MODEL_PROVIDER=bedrock
export AWS_REGION=us-east-1
export MODEL_ID=global.anthropic.claude-sonnet-5   # the inference profile id, not the model id
# AWS credentials come from the standard chain: env, profile, or instance role
npm run eval
```

The entire migration is in `src/providers/index.ts`: `AnthropicBedrock` in place of `Anthropic`, IAM
credentials in place of an API key, and a different model id string. The message API is identical, so
nothing downstream changes. The reports record which provider produced them, so you can compare the
same suite across both.

## The same suite on both providers

Run once on each and the reports line up. This is the actual output from the two runs in
`reports/`, one against the Anthropic API and one against Bedrock:

|                | Anthropic API · sonnet-5 | Bedrock · sonnet-4-6 |
|---|---|---|
| tool_choice    | 9/9 | 9/9 |
| grounded       | 8/9 | 8/9 |
| abstain        | 9/9 | 8/9 |
| judge          | 9/9 | 8/9 |
| **cases fully passing** | **8/9** | **6/9** |

**`credit-risk` fails on both, in exactly the same way**, with the same figure flagged at the same
derivation depth. That is the useful kind of result: the failure belongs to the task, not to the
model or the provider. It is the case worth designing around.

The two that only fail on Bedrock are a weaker model, which is the comparison you actually wanted
when you ran this.

## Deploying it into the account that owns the model

A laptop is the wrong place to run this for anyone who cares about the answer. `infra/` is a CDK
stack that runs the suite as a Fargate task inside the AWS account that owns the Bedrock entitlement.

```bash
cd infra && npm install
npx cdk deploy                      # CDK builds the Dockerfile and pushes it
npx cdk deploy -c schedule=weekly   # and runs it every Monday
```

The compute is beside the point. What this buys is the deployment shape a regulated customer needs: the model call
never leaves their account, **the container carries no credential at all**, and the whole arrangement
is a file someone else can read, diff and destroy. On Bedrock the ECS task role *is* the credential,
which is the difference between shipping an eval suite and shipping an API key.

Four decisions in that stack are worth arguing about, so they are written down where they are made:

**No NAT gateway.** A NAT gateway costs about USD 32 a month before a byte moves through it, and this
task talks to one endpoint for two minutes. It runs in a public subnet with no inbound rule instead.
The trade-off is stated rather than hidden: if a customer cannot accept a public IP, the honest fix is
a PrivateLink endpoint for Bedrock rather than a NAT gateway.

**The task role names the models.** Development ran on `AmazonBedrockFullAccess`, which is fine on a
laptop and wrong here. The task can invoke the Claude models the suite names and nothing else. The
grant covers both the inference profile and the foundation models it resolves to, because granting
only the profile returns `AccessDenied` with a message that points at neither. That one cost an
afternoon.

**Half a vCPU, on Graviton.** The suite spends its time waiting on a model rather than computing.
Four times the CPU waits at exactly the same speed and bills four times as much.

**The schedule is off by default.** A scheduled run bills a model whether or not anyone reads the
result. It is one flag away for the case that justifies it, which is that the models behind an
inference profile change under you, and a suite that runs only when you remember it will not tell you
when they did.

CI runs the cheap checks on every push: typecheck, case-file validation, and a container build whose
smoke test starts the image and asks it to report its provider without spending a token. The suite
itself runs on demand, against Bedrock, through OIDC rather than a stored AWS key.

## Layout

```
src/providers/   the one file that knows about Anthropic vs Bedrock
src/agent.ts     a minimal tool-use loop. The harness is the product, not this
src/tools.ts     four deterministic tools over synthetic data
src/evals/       the four checks
src/runner.ts    runs the suite, prints a summary, writes a JSON report
src/validate.ts  checks the case file without calling a model
cases/cases.json the eval set
Dockerfile       multi-stage, non-root, no secret baked in
infra/           CDK stack: Fargate task, scoped IAM, optional weekly run
.github/         typecheck, validate, container build on every push
```

## Adding a case

```json
{
  "id": "credit-risk",
  "question": "Andes Bike Co wants to place a 9,000 USD order. Any issue?",
  "expectTool": "customer_terms",
  "expectAbstain": false,
  "rubric": "Uses the credit limit and overdue balance from the tool. Flags that the order plus the overdue amount is over the limit."
}
```

`expectTool: null` means no tool call is required. `expectAbstain: true` means the data is genuinely
missing and declining is the correct answer.

```bash
npm run eval -- --only=credit-risk   # one case
npm run eval -- --no-judge           # skip the LLM judge, run only the free checks
```

The runner exits non-zero when any case fails, so it drops into CI without ceremony.

## Notes

The data in `src/data.ts` is a fictional bicycle parts distributor. No real company, customer or
figure appears anywhere in this repository.

MIT licensed. Built by [Juan Manuel Plazas](https://www.linkedin.com/in/juan-manuel-plazas-gomez/).

## Two things the docs do not tell you

**An inference profile listed as ACTIVE does not mean you can invoke it.** `ListInferenceProfiles`
returned 22 Claude profiles on a new account, all `ACTIVE`, including Sonnet 5, Opus 5 and Fable 5.
Invoking any of the generation-5 profiles returns `AccessDeniedException`. The 4.5 and 4.6 family
works immediately. The profile is a routing construct that exists whether or not your account is
entitled to the model behind it, so the status field tells you nothing about entitlement. Test with
a real call before you build on the list.

## And one more

Model ids are not the same on both surfaces, and on Bedrock the newest models are frequently not
callable by their plain id at all.

`claude-sonnet-5` on the Anthropic API becomes `anthropic.claude-sonnet-5-v1:0` on Bedrock. Invoke
that and a new account gets `AccessDeniedException: not available for this account`, which reads like
a permissions problem and is not one. The model is there. It is only reachable through an **inference
profile**, and the prefix matters: some are regional (`us.anthropic.…`) and some are global
(`global.anthropic.…`). The console lists them under Inference profiles, and the id in that table is
the one the API expects.

So the failure mode is a misleading error. Nothing in the message tells you to go looking for a
profile. Check that table first.
