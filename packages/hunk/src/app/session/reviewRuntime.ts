import { createNativeSessionBrokerLifecycleClock } from "@hunk/session-broker";
import type { AppBootstrap } from "../../core/bootstrap";
import { resolveCanonicalPath } from "../../core/run/paths";
import { SessionBrokerClient } from "../../session/broker/brokerClient";
import { reportHunkSessionBrokerLifecycleDefect } from "../../session/broker/lifecycleDefect";
import { ReviewProducer, type ReviewProducerSurface } from "../review/producer";
import { createInitialSessionSnapshot, createSessionRegistration } from "./registration";

export interface ReviewSessionRuntime {
  hostClient: SessionBrokerClient;
  reviewProducer: ReviewProducer;
  stop(): void;
}

/** Create broker and producer resources for one independently mountable review surface. */
export function createReviewSessionRuntime(
  bootstrap: AppBootstrap,
  cwd = process.cwd(),
  options: {
    surface?: ReviewProducerSurface;
    /** Register under this session id instead of a new one, for a session a terminal resumed. */
    sessionId?: string;
  } = {},
): ReviewSessionRuntime {
  const reviewProducer = new ReviewProducer(
    { files: bootstrap.changeset.files, sourceLabel: bootstrap.changeset.sourceLabel },
    { surface: options.surface ?? "terminal" },
  );
  const publication = reviewProducer.getPublication();
  const lifecycleClock = createNativeSessionBrokerLifecycleClock();
  const hostClient = new SessionBrokerClient(
    // `--session-path` selectors are canonical too, so both ends name one directory one way.
    createSessionRegistration(bootstrap, publication, resolveCanonicalPath(cwd), options.sessionId),
    createInitialSessionSnapshot(bootstrap, publication),
    { lifecycleClock, onDefect: reportHunkSessionBrokerLifecycleDefect },
  );
  hostClient.start();
  let stopped = false;
  return {
    hostClient,
    reviewProducer,
    stop() {
      if (stopped) return;
      hostClient.stop();
      stopped = true;
    },
  };
}
