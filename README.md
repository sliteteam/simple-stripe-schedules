# simple-stripe-schedules

## Easily schedule Stripe subscription changes

This package exposes a `scheduleSubscriptionUpdates` function that will build the array of phases required to achieve the desired scheduling.

Example:

```ts
const schedule = await stripe.subscriptionSchedules.retrieve(scheduleId)
const subscription = await stripe.subscriptions.retrieve(subscriptionId)
const updatedPhases = scheduleSubscriptionUpdates(schedule, {
  activeDiscounts: subscription.discounts,
  propertyUpdates: [
    {
      quantity: 6,
      scheduled_at: 1739538925,
    },
    {
      quantity: 42,
      scheduled_at: 1747221323,
    },
  ],
})
await stripe.subscriptionSchedules.update(schedule.id, { phases: updatedPhases })
```

## Subscriptions with several items

On a phase holding several items, each update names the item it changes, in one of two ways:

- `itemIndex`: the position of the item. It requires every current and future phase to hold the same number of items.
- `selectItem`: a function receiving the items of a phase and returning the position of the targeted one. It is called on every phase the update applies to, so phases may hold different items, in a different order, or plan a price change. Scheduling throws if it returns a position that is not in the phase.

```ts
const selectSeats = (items) => items.findIndex((item) => seatPriceIds.includes(item.price))

scheduleSubscriptionUpdates(schedule, {
  activeDiscounts: subscription.discounts,
  propertyUpdates: [
    { selectItem: selectSeats, quantity: 6, scheduled_at: 1739538925 },
    { selectItem: selectSeats, quantity: 42, scheduled_at: 1747221323 },
  ],
})
```

Updates target the same item when they share the same selector function, so reuse one function across the updates of an item. Selectors see each phase as it stands before the updates.

## Discounts

When a phase starts, Stripe redeems the phase's coupons again unless a discount from the same coupon is still active. Splitting a phase therefore creates new redemption points: once the original discount expired, copying its coupon onto the phases cut from it would grant the discount a second time, mid-period.

To keep splits billing-neutral, `activeDiscounts` (the subscription's current `discounts`) is required:

- Phases cut from a phase that already started reference the active discounts by ID, so a running discount keeps running and an expired one is never redeemed again.
- A phase never references a discount that ends by the time the phase starts, since Stripe rejects it. Only expanded discounts tell when they end: retrieve the subscription with `expand: ['discounts']`.
- Phases that have not started yet keep the coupons and promotion codes they plan to redeem. References to discounts that are no longer active are dropped, since Stripe rejects them.
- The legacy `coupon` field is folded into `discounts`, since Stripe rejects updates setting both.

## Billing cycle resets

A phase with `billing_cycle_anchor: "phase_start"` resets the billing cycle when it starts, billing a fresh period and crediting the unused time. The reset belongs to that phase alone:

- Phases split from it do not copy the reset, so scheduled updates never move the renewal date.
- A phase that resets the cycle is never merged into the phase before it, so a planned reset is kept even when both phases have the same items and discounts.

## Contributing

To install dependencies:

```bash
bun install
```

To test:

```bash
bun test
```

To build:

```bash
bun run build
```
