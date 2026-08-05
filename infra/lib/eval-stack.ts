import { Stack, StackProps, RemovalPolicy, CfnOutput } from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as iam from "aws-cdk-lib/aws-iam";
import * as logs from "aws-cdk-lib/aws-logs";
import * as ecrAssets from "aws-cdk-lib/aws-ecr-assets";
import * as ecr from "aws-cdk-lib/aws-ecr";
import * as events from "aws-cdk-lib/aws-events";
import * as targets from "aws-cdk-lib/aws-events-targets";
import type { Construct } from "constructs";

/**
 * Runs the eval suite as a Fargate task inside the account that owns the model.
 *
 * Why this stack exists at all. The suite already runs on a laptop, so putting
 * it on ECS is not about compute. It is about the deployment shape a regulated
 * customer actually needs: the model call never leaves their account, the
 * container carries no credential, and the whole thing is a file someone else
 * can read, diff and destroy.
 */
export class EvalStack extends Stack {
  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);

    /* ─────────────────────────── network ───────────────────────────
     * Public subnets and no NAT gateway, on purpose.
     *
     * A NAT gateway is about USD 32 a month before a byte moves through it.
     * This task talks to one endpoint, runs for a couple of minutes and stops.
     * Paying a standing monthly cost so an occasional job can egress privately
     * is the kind of default that quietly turns a demo into a line item.
     *
     * The trade-off is stated rather than hidden: the task gets a public IP and
     * no inbound rule. If a customer requires no public IP, the honest fix is a
     * PrivateLink endpoint for Bedrock, not a NAT gateway.
     */
    const vpc = new ec2.Vpc(this, "Vpc", {
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [
        { name: "public", subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
      ],
    });

    // Container Insights stays off. It bills per metric and this task runs for
    // two minutes; CloudWatch Logs already carries everything worth reading.
    const cluster = new ecs.Cluster(this, "Cluster", {
      vpc,
      containerInsightsV2: ecs.ContainerInsights.DISABLED,
    });

    /* ──────────────────────────── logging ────────────────────────────
     * Two weeks. Long enough to debug a bad run, short enough that nobody
     * inherits a log group growing forever.
     */
    const logGroup = new logs.LogGroup(this, "Logs", {
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    /* ────────────────────────── the task role ──────────────────────────
     * This is the part worth reading.
     *
     * The account this was developed against used AmazonBedrockFullAccess,
     * which is fine on a laptop and wrong here. The task can invoke the models
     * the suite actually names and nothing else. It cannot list, cannot create
     * a provisioned throughput, cannot touch another model family.
     *
     * The two-ARN grant is not belt and braces. Invoking through an inference
     * profile needs permission on the profile AND on the foundation models the
     * profile resolves to, in every region it can route to. Granting only the
     * profile returns AccessDenied with a message that points at neither.
     * That cost me an afternoon, so it is written down here.
     */
    const taskRole = new iam.Role(this, "TaskRole", {
      assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com"),
      description: "Invokes only the Claude models the eval suite names",
    });

    taskRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
        resources: [
          // the inference profile, in this account
          `arn:aws:bedrock:${this.region}:${this.account}:inference-profile/*anthropic.claude-*`,
          // the foundation models it routes to, in any region
          "arn:aws:bedrock:*::foundation-model/anthropic.claude-*",
        ],
      }),
    );

    /* ──────────────────────────── the task ────────────────────────────
     * 0.5 vCPU is deliberate. The suite spends its time waiting on a model,
     * not computing. Sizing this to 2 vCPU would cost four times as much to
     * wait at exactly the same speed.
     */
    const task = new ecs.FargateTaskDefinition(this, "Task", {
      cpu: 512,
      memoryLimitMiB: 1024,
      taskRole,
      runtimePlatform: {
        cpuArchitecture: ecs.CpuArchitecture.ARM64, // Graviton, cheaper for the same wait
        operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
      },
    });

    /* Two ways in, because the two callers are different.
     *
     * A developer runs `cdk deploy` and wants CDK to build the Dockerfile and
     * push it. CI has already built and scanned an image and must deploy that
     * exact digest rather than rebuild it, or the thing that was tested is not
     * the thing that ships.
     *
     *   cdk deploy                                  -> build from source
     *   cdk deploy -c imageUri=<account>.dkr.ecr…   -> use what CI produced
     */
    const imageUri = this.node.tryGetContext("imageUri") as string | undefined;

    task.addContainer("suite", {
      image: imageUri ? this.fromEcrUri(imageUri) : ecs.ContainerImage.fromAsset("..", {
        platform: ecrAssets.Platform.LINUX_ARM64, // must match the task's Graviton runtime
      }),
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: "eval", logGroup }),
      environment: {
        MODEL_PROVIDER: "bedrock",
        AWS_REGION: this.region,
        MODEL_ID: this.node.tryGetContext("modelId") ?? "global.anthropic.claude-sonnet-4-6",
      },
      // No secret is mounted. On Bedrock the task role is the credential, which
      // is the whole argument for running it here instead of calling an API key.
    });


    /* ───────────────────────── optional schedule ─────────────────────────
     * Off by default, because a scheduled run bills a model whether or not
     * anyone reads the result. Turn it on with:  cdk deploy -c schedule=weekly
     *
     * When it is on, it answers the question an eval suite is for: the models
     * behind an inference profile change under you, and a suite that only runs
     * when you remember to run it will not tell you when they did.
     */
    if (this.node.tryGetContext("schedule") === "weekly") {
      new events.Rule(this, "Weekly", {
        schedule: events.Schedule.cron({ weekDay: "MON", hour: "11", minute: "0" }),
        targets: [
          new targets.EcsTask({
            cluster,
            taskDefinition: task,
            subnetSelection: { subnetType: ec2.SubnetType.PUBLIC },
            assignPublicIp: true,
            retryAttempts: 0, // a failed eval is a result, not a transient error
          }),
        ],
      });
    }

    new CfnOutput(this, "RunCommand", {
      description: "Run the suite once",
      value: [
        `aws ecs run-task --cluster ${cluster.clusterName}`,
        `--task-definition ${task.family}`,
        "--launch-type FARGATE",
        `--network-configuration "awsvpcConfiguration={subnets=[${vpc.publicSubnets
          .map((s) => s.subnetId)
          .join(",")}],assignPublicIp=ENABLED}"`,
      ].join(" "),
    });

    new CfnOutput(this, "LogGroupName", {
      description: "Where the run writes its output",
      value: logGroup.logGroupName,
    });
  }

  /**
   * Turns an ECR image URI into a container image the execution role can pull.
   *
   * `ContainerImage.fromRegistry` treats an ECR URI as any public registry and
   * grants nothing, so the task dies at start with CannotPullContainerError,
   * which reads like a network fault and is not one. Going through the ECR
   * repository construct makes CDK attach the pull policy itself.
   *
   *   <account>.dkr.ecr.<region>.amazonaws.com/<repository>:<tag>
   */
  private fromEcrUri(uri: string): ecs.ContainerImage {
    const m = uri.match(/^(\d{12})\.dkr\.ecr\.([a-z0-9-]+)\.amazonaws\.com\/(.+?)(?::(.+))?$/);
    if (!m) throw new Error(`imageUri is not an ECR image URI: ${uri}`);
    const [, account, region, repositoryName, tag] = m;

    const repo = ecr.Repository.fromRepositoryAttributes(this, "ImageRepo", {
      repositoryName,
      repositoryArn: `arn:aws:ecr:${region}:${account}:repository/${repositoryName}`,
    });
    return ecs.ContainerImage.fromEcrRepository(repo, tag ?? "latest");
  }
}
