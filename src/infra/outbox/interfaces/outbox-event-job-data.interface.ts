/** Only a wake-up: the worker reads the event itself, so no payload is copied into Redis. */
export interface IOutboxEventJobData {
  readonly publicId: string
}
