import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import {
  ArgumentsHost,
  BadRequestException,
  Body,
  Catch,
  ConflictException,
  Controller,
  ExceptionFilter,
  Get,
  Header,
  HttpException,
  HttpStatus,
  Module,
  Param,
  Post,
  Query,
  Req,
  Sse,
  UseGuards,
  ValidationPipe,
} from "@nestjs/common";
import { static as files, Request, Response, NextFunction } from "express";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  collectDefaultMetrics,
  Gauge,
  Histogram,
  register,
} from "prom-client";
import { timer, concatMap, from } from "rxjs";
import { init, db, Ledger } from "./store";
import { Command, Login, RefreshDto } from "./hearing";
import { charter, analyse, plan, compile, decode, report } from "./logic";
import { parseCharter, canonicalizeCharter } from "./engine";
import { MarginNote, Note, visible } from "./mail";
import { AuthService, SessionGuard } from "./auth";
import { AnalysisJobService } from "./jobs";
import { PressService } from "./press.service";
import { buildOpenApiSpec } from "./openapi";
import {
  buildTraceparent,
  INSTANCE_ID,
  parseTraceparent,
  redactSecrets,
} from "./config";

const latency = new Histogram({
  name: "postmark_http_seconds",
  help: "HTTP latency in seconds",
  labelNames: ["method", "status"],
  buckets: [0.005, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
});

const outboxPendingGauge = new Gauge({
  name: "postmark_outbox_pending",
  help: "Pending outbox dispatches not yet published to bulletins",
});

collectDefaultMetrics();

type AuthedRequest = Request & {
  actor: string;
  sid: string;
  requestId?: string;
  traceId?: string;
};

@Catch()
class StructuredErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<AuthedRequest>();
    const res = ctx.getResponse<Response>();

    const statusCode =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    const rawResp =
      exception instanceof HttpException ? exception.getResponse() : null;
    const message =
      typeof rawResp === "string"
        ? rawResp
        : rawResp && typeof rawResp === "object" && "message" in rawResp
          ? Array.isArray((rawResp as { message: unknown }).message)
            ? (rawResp as { message: string[] }).message.join("; ")
            : String((rawResp as { message: unknown }).message)
          : exception instanceof Error
            ? exception.message
            : "Internal server error";

    const errorName =
      exception instanceof HttpException
        ? exception.name.replace(/Exception$/, "")
        : "InternalServerError";

    res.status(statusCode).json({
      statusCode,
      error: errorName,
      message,
      requestId: req.requestId || res.getHeader("X-Request-Id") || randomUUID(),
      instanceId: INSTANCE_ID,
      traceId: req.traceId || "",
      path: req.path,
      timestamp: new Date().toISOString(),
    });
  }
}

@Controller()
class PublicController {
  constructor(private readonly authService: AuthService) {}

  @Get("health")
  async health() {
    await db.query("SELECT 1");
    return { ok: true, node: INSTANCE_ID, instanceId: INSTANCE_ID };
  }

  @Get("metrics")
  @Header("Content-Type", "text/plain; version=0.0.4")
  async metrics() {
    try {
      const rows = await db.query(
        "SELECT COUNT(*) AS cnt FROM dispatch WHERE status IN ('pending', 'sent')",
      );
      const cnt = Number(rows?.[0]?.cnt ?? rows?.[0]?.CNT ?? 0);
      outboxPendingGauge.set(Number.isFinite(cnt) ? cnt : 0);
    } catch {
      // ignore if table not ready
    }
    return register.metrics();
  }

  @Get("api/openapi.json")
  openapi() {
    return buildOpenApiSpec();
  }

  @Post("login")
  login(@Body() input: Login) {
    return this.authService.login(input.name, input.password);
  }

  @Post("refresh")
  refresh(@Body() input: RefreshDto) {
    return this.authService.refresh(input.refreshToken);
  }

  @Post("logout")
  @UseGuards(SessionGuard)
  logout(@Req() req: AuthedRequest) {
    return this.authService.logout(req.sid);
  }
}

@Controller("api")
@UseGuards(SessionGuard)
class HearingController {
  constructor(private readonly ledger: Ledger) {}

  @Get("charter")
  getCharter() {
    return charter;
  }

  @Get("charter/canonical")
  getCanonicalCharter() {
    return canonicalizeCharter(charter);
  }

  @Post("charter/validate")
  validateCharter(@Body() body: unknown) {
    const raw =
      body && typeof body === "object" && "source" in body
        ? String((body as { source: unknown }).source)
        : (body as Record<string, unknown>);
    const res = parseCharter(raw as string | typeof charter);
    return {
      ok: res.ok,
      diagnostics: res.diagnostics,
      charter: res.charter,
      canonical: res.charter ? canonicalizeCharter(res.charter) : undefined,
    };
  }

  @Get("hearing/:id")
  state(@Param("id") id: string, @Query("at") at?: string) {
    return this.ledger.read(id, at === undefined ? undefined : Number(at));
  }

  @Get("hearing/:id/events")
  events(@Param("id") id: string) {
    return this.ledger.events(id);
  }

  @Get("hearing/:id/replay")
  replay(@Param("id") id: string, @Query("at") at?: string) {
    return this.ledger.replay(id, at === undefined ? undefined : Number(at));
  }

  @Get("hearing/:id/ruling")
  ruling(@Param("id") id: string, @Query("at") at?: string) {
    return this.ledger.ruling(id, at === undefined ? undefined : Number(at));
  }

  @Post("hearing/:id")
  command(
    @Param("id") id: string,
    @Body() c: Command,
    @Req() req: AuthedRequest,
  ) {
    return this.ledger.apply(id, c, req.actor);
  }

  @Sse("hearing/:id/feed")
  feed(@Param("id") id: string, @Query("after") after = "0") {
    let cursor = Number.isFinite(Number(after)) ? Number(after) : 0;
    return timer(0, 1200).pipe(
      concatMap(() => this.ledger.events(id)),
      concatMap((rows) =>
        from(
          rows
            .filter((e) => e.version > cursor)
            .map((e) => {
              cursor = e.version;
              return {
                id: String(cursor),
                data: {
                  version: cursor,
                  action: e.command.action,
                  actor: e.actor,
                  letter: e.command.letter ?? null,
                },
              };
            }),
        ),
      ),
    );
  }
}

@Controller("api/hearing/:id")
@UseGuards(SessionGuard)
class AnalysisController {
  constructor(private readonly jobs: AnalysisJobService) {}

  @Get("plan")
  getPlan() {
    return plan();
  }

  @Get("analysis")
  getAnalysis(@Query("permits") ids = "") {
    return analyse(ids ? ids.split(",").filter(Boolean) : []);
  }

  @Post("check")
  check(@Body() data: { bits: string; permits?: string[] }) {
    if (
      typeof data?.bits !== "string" ||
      data.bits.length !== charter.letters.length ||
      /[^01]/.test(data.bits)
    ) {
      throw new BadRequestException(
        `Invalid register word (expected ${charter.letters.length} binary digits).`,
      );
    }
    return report(decode(data.bits), compile(data.permits ?? []));
  }

  @Get("jobs")
  listJobs(@Param("id") id: string) {
    return this.jobs.list(id);
  }

  @Post("jobs")
  async createJob(@Param("id") id: string, @Req() req: AuthedRequest) {
    const job = await this.jobs.create(id, req.actor);
    // In single-process (no Redis) profile, execute asynchronously inline
    if (!process.env.REDIS_URL) {
      void this.jobs.runToCompletion(job.id, INSTANCE_ID);
    }
    return job;
  }

  @Get("jobs/:jobId")
  getJob(@Param("id") id: string, @Param("jobId") jobId: string) {
    return this.jobs.get(id, jobId);
  }

  @Post("jobs/:jobId/cancel")
  cancelJob(@Param("id") id: string, @Param("jobId") jobId: string) {
    return this.jobs.cancel(id, jobId);
  }
}

@Controller("api/hearing/:id")
@UseGuards(SessionGuard)
class NotesController {
  @Get("notes")
  async notes(@Param("id") id: string) {
    const rows = await db
      .getRepository(MarginNote)
      .find({ where: { hearing: id }, order: { uid: "ASC" } });
    return {
      rows,
      visible: visible(
        rows.map((r) => ({ ...r.payload, actor: r.actor })),
      ),
    };
  }

  @Post("notes")
  async write(
    @Param("id") id: string,
    @Body() note: Note,
    @Req() req: AuthedRequest,
  ) {
    const trimmed = note.text.trim();
    if (trimmed.length < 1 || trimmed.length > 90) {
      throw new BadRequestException("Note text (trimmed) must be 1–90 chars.");
    }
    const normalized: Note = { ...note, text: trimmed };
    const repo = db.getRepository(MarginNote);
    const uid = `${id}:${normalized.tag}`;
    const prev = await repo.findOneBy({ uid });
    if (prev) {
      if (
        prev.actor !== req.actor ||
        JSON.stringify(prev.payload) !== JSON.stringify(normalized)
      ) {
        throw new ConflictException(`Note tag "${normalized.tag}" already in use.`);
      }
      return this.notes(id);
    }
    await repo.insert({
      uid,
      actor: req.actor,
      hearing: id,
      payload: normalized,
    });
    return this.notes(id);
  }
}

@Controller("api/hearing/:id")
@UseGuards(SessionGuard)
class PublicationController {
  constructor(private readonly press: PressService) {}

  @Get("bulletins")
  bulletins(@Param("id") id: string) {
    return this.press.listBulletins(id);
  }

  @Get("bulletins/coverage")
  coverage(@Param("id") id: string) {
    return this.press.coverage(id);
  }
}

@Module({
  providers: [AuthService, SessionGuard],
  exports: [AuthService, SessionGuard],
})
class AuthModule {}

@Module({
  imports: [AuthModule],
  controllers: [HearingController],
  providers: [Ledger],
  exports: [Ledger],
})
class HearingModule {}

@Module({
  imports: [AuthModule],
  controllers: [AnalysisController],
  providers: [AnalysisJobService],
})
class AnalysisModule {}

@Module({
  imports: [AuthModule],
  controllers: [NotesController],
})
class NotesModule {}

@Module({
  imports: [AuthModule],
  controllers: [PublicationController],
  providers: [PressService],
})
class PublicationModule {}

@Module({
  imports: [
    AuthModule,
    HearingModule,
    AnalysisModule,
    NotesModule,
    PublicationModule,
  ],
  controllers: [PublicController],
})
export class AppModule {}

export async function createApp() {
  await init();
  const app = await NestFactory.create(AppModule, { logger: ["error", "warn"] });
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.useGlobalFilters(new StructuredErrorFilter());
  app.use((req: AuthedRequest, res: Response, next: NextFunction) => {
    const requestId =
      (typeof req.headers["x-request-id"] === "string" &&
        req.headers["x-request-id"]) ||
      randomUUID();
    const traceId = parseTraceparent(
      typeof req.headers.traceparent === "string"
        ? req.headers.traceparent
        : undefined,
    );
    req.requestId = requestId;
    req.traceId = traceId;
    res.setHeader("X-Request-Id", requestId);
    res.setHeader("X-Node", INSTANCE_ID);
    res.setHeader("X-Instance-Id", INSTANCE_ID);
    res.setHeader("traceparent", buildTraceparent(traceId));

    const stop = latency.startTimer();
    res.on("finish", () => {
      const seconds = stop({
        method: req.method,
        status: String(res.statusCode),
      });
      console.log(
        JSON.stringify(
          redactSecrets({
            requestId,
            traceId,
            instanceId: INSTANCE_ID,
            method: req.method,
            path: req.path,
            status: res.statusCode,
            seconds,
          }),
        ),
      );
    });
    next();
  });

  app.use(files("public"));
  // SPA fallback for client-side routes
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (
      req.method === "GET" &&
      !req.path.startsWith("/api") &&
      !req.path.startsWith("/health") &&
      !req.path.startsWith("/metrics") &&
      !req.path.includes(".")
    ) {
      res.sendFile(join(process.cwd(), "public", "index.html"), (err) => {
        if (err) next();
      });
      return;
    }
    next();
  });
  return app;
}

if (require.main === module) {
  createApp()
    .then((app) =>
      app.listen(
        Number(process.env.PORT || 3000),
        process.env.HOST || "127.0.0.1",
      ),
    )
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
