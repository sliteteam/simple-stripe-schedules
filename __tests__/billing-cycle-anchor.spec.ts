import { beforeAll, describe, expect, it } from "bun:test";
import { addDays, endOfDay, getUnixTime } from "date-fns";
import type Stripe from "stripe";
import timekeeper from "timekeeper";

import { scheduleSubscriptionUpdates } from "../src/index";

const NOW = "2026-11-30T15:00:00Z";

function buildPhase({
	start,
	end,
	quantity,
	billingCycleAnchor = null,
}: {
	start: number;
	end: number;
	quantity: number;
	billingCycleAnchor?: Stripe.SubscriptionSchedule.Phase.BillingCycleAnchor | null;
}): Stripe.SubscriptionSchedule.Phase {
	return {
		add_invoice_items: [],
		application_fee_percent: null,
		billing_cycle_anchor: billingCycleAnchor,
		billing_thresholds: null,
		collection_method: "charge_automatically",
		coupon: null,
		currency: "usd",
		default_payment_method: null,
		description: null,
		discounts: [],
		end_date: end,
		invoice_settings: null,
		items: [
			{
				billing_thresholds: null,
				discounts: [],
				metadata: {},
				plan: "price_super",
				price: "price_super",
				quantity,
			},
		],
		metadata: {},
		on_behalf_of: null,
		proration_behavior: "create_prorations",
		start_date: start,
		transfer_data: null,
		trial_end: null,
	};
}

function anchors(phases: Stripe.SubscriptionScheduleUpdateParams.Phase[]) {
	return phases.map(({ start_date, billing_cycle_anchor }) => ({
		start_date,
		billing_cycle_anchor,
	}));
}

describe("billing cycle resets on scheduled phases", () => {
	let renewalAlignedAt: number;
	let endOfToday: number;
	let renewal: number;
	let nextResetAt: number;

	beforeAll(() => {
		timekeeper.freeze(NOW);
		renewalAlignedAt = getUnixTime(addDays(new Date(), -10));
		endOfToday = getUnixTime(endOfDay(new Date()));
		renewal = getUnixTime(addDays(new Date(), 355));
		nextResetAt = getUnixTime(addDays(new Date(), 200));
	});

	it("does not reset the cycle again on a phase split from one that reset it", () => {
		const phases = scheduleSubscriptionUpdates(
			{
				end_behavior: "release",
				phases: [
					buildPhase({
						start: renewalAlignedAt,
						end: renewal,
						quantity: 15,
						billingCycleAnchor: "phase_start",
					}),
				],
			},
			{
				activeDiscounts: [],
				propertyUpdates: [
					{
						quantity: 16,
						scheduled_at: endOfToday,
						proration_behavior: "create_prorations",
					},
					{
						quantity: 16,
						scheduled_at: renewal,
						proration_behavior: "create_prorations",
					},
				],
			},
		);

		expect(anchors(phases)).toEqual([
			{ start_date: renewalAlignedAt, billing_cycle_anchor: "phase_start" },
			{ start_date: endOfToday, billing_cycle_anchor: undefined },
		]);
	});

	it("keeps a reset planned on a phase that has not started", () => {
		const phases = scheduleSubscriptionUpdates(
			{
				end_behavior: "release",
				phases: [
					buildPhase({ start: renewalAlignedAt, end: nextResetAt, quantity: 15 }),
					buildPhase({
						start: nextResetAt,
						end: renewal,
						quantity: 15,
						billingCycleAnchor: "phase_start",
					}),
				],
			},
			{
				activeDiscounts: [],
				propertyUpdates: [
					{
						quantity: 16,
						scheduled_at: endOfToday,
						proration_behavior: "create_prorations",
					},
				],
			},
		);

		expect(anchors(phases)).toEqual([
			{ start_date: renewalAlignedAt, billing_cycle_anchor: undefined },
			{ start_date: endOfToday, billing_cycle_anchor: undefined },
			{ start_date: nextResetAt, billing_cycle_anchor: "phase_start" },
		]);
	});
});
