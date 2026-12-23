import type { SesRegion } from "../constants";
import type { Feedback } from "./mail-store";

/** What a notification turned out to be, once it is known to come from the provider. */
export type Notification =
  | { readonly kind: "confirmation"; readonly confirm: () => Promise<void> }
  | {
      readonly kind: "feedback";
      readonly id: string;
      readonly feedback: readonly Feedback[];
    };

export interface Topic {
  readonly region: SesRegion;
  readonly topic_arn: string;
}

export interface FeedbackSource {
  /** `null` for anything the provider did not sign for this topic just now. The topic is asked for only once the body reads as a notification. */
  verified(
    body: string,
    topicOf: () => Promise<Topic | null>,
  ): Promise<Notification | null>;
}
