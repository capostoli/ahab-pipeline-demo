// Stand-in for the forwarding function.
// In production it is a small serverless function that owns the ad network identity.
// The job host sends it a request to forward and gets the ad network's reply back unchanged.
// Because of this, the job host holds no ad network credential.
//
// The caller must not retry automatically. A retry after a timeout can ingest the same events twice.

export class LambdaTimeoutError extends Error {
  constructor() {
    super('The forwarding function did not answer in time. The result of the upload is not known.');
    this.name = 'LambdaTimeoutError';
  }
}

export function createForwarder({ google, bus }) {
  // Tests can set a fault for the next calls: 'timeout-after-delivery' or 'timeout-before-delivery'.
  const faults = [];

  return {
    injectFault: (fault) => faults.push(fault),

    invoke(request) {
      const fault = faults.shift();
      if (fault === 'timeout-before-delivery') throw new LambdaTimeoutError();
      const reply = google.ingest(request.body);
      bus.send('forwarder', 'google', 'conversion events', request.body.events.length);
      if (fault === 'timeout-after-delivery') throw new LambdaTimeoutError();
      return { statusCode: reply.statusCode, forwarded_response: reply };
    },
  };
}
