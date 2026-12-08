import type Stripe from "stripe";
import {
	applyPropertyUpdatesOnNewPhases,
	assertCurrentAndFuturePhasesHaveConsistentItemCount,
	assertHasNoPastPhases,
	assertItemIndexInBounds,
	assertPhasesAreContinuous,
	buildPhaseListFromExistingPhasesAndPropertyUpdates,
	getPhaseUpdateParamsFromExistingPhase,
	mergeAdjacentPhaseUpdates,
	type NormalizedScheduledPropertyUpdates,
	removePastPhases,
} from "./utils";
import { type ActiveDiscount, resolvePhaseDiscounts } from "./discounts";
import type { ItemSelector, ScheduledPropertyUpdates } from "./types";

export type { ActiveDiscount, ItemSelector, ScheduledPropertyUpdates };

/**
 * Schedules a value change for a property (quantity, price...) at a specific time.
 *
 * Existing phases will be preserved, and property updates will be applied on top of them.
 * New phases will be created to accommodate the property updates.
 * Consecutive phases with identical properties will be merged into a single phase.
 *
 * @param existingPhases Array of preexisting phases in the schedule if any. Pass an empty array if there aren't any.
 * @param propertyUpdates Array of ScheduledPropertyUpdates objects that represent the property updates to apply.
 * @param activeDiscounts The subscription's current `discounts`. Phases cut from a phase that already started reference them instead of redeeming the phase's coupons again.
 * @returns Array of SubscriptionScheduleUpdateParams.Phase objects that represent the updated phases and can be passed to stripe.subscriptionSchedules.update
 */
export function scheduleSubscriptionUpdates(
	schedule: Pick<Stripe.SubscriptionSchedule, "phases" | "end_behavior">,
	{
		propertyUpdates,
		cancelAt,
		activeDiscounts,
	}: {
		propertyUpdates?: ScheduledPropertyUpdates[];
		cancelAt?: number;
		activeDiscounts: ActiveDiscount[];
	},
): Stripe.SubscriptionScheduleUpdateParams.Phase[] {
	const { phases: existingPhases, end_behavior } = schedule;

	const now = Date.now() / 1000;
	const firstRelevantPhase = existingPhases?.find(
		(phase) => !phase.end_date || phase.end_date > now,
	);

	// Default the target to the first item for backwards compatibility on
	// single-item phases. On multi-item phases, callers must target explicitly.
	const normalizedPropertyUpdates:
		| NormalizedScheduledPropertyUpdates[]
		| undefined = propertyUpdates?.map(
		({ itemIndex, selectItem, ...update }) => {
			if (selectItem && itemIndex !== undefined) {
				throw new Error(
					`An update targets its item with either itemIndex or selectItem, not both`,
				);
			}
			if (selectItem) {
				return { ...update, target: selectItem };
			}
			if (itemIndex !== undefined) {
				return { ...update, target: itemIndex };
			}
			if (firstRelevantPhase && firstRelevantPhase.items.length > 1) {
				throw new Error(
					`Phase has multiple items but no itemIndex was provided to target the update`,
				);
			}
			return { ...update, target: 0 };
		},
	);

	// A position only designates the same item in every phase when they all
	// hold the same items: selectors are checked on each phase they resolve on.
	const targetedItemIndexes = (normalizedPropertyUpdates ?? [])
		.map((update) => update.target)
		.filter((target) => typeof target === "number");

	if (existingPhases && targetedItemIndexes.length) {
		assertCurrentAndFuturePhasesHaveConsistentItemCount(existingPhases);
	}
	if (firstRelevantPhase) {
		assertItemIndexInBounds(
			targetedItemIndexes,
			firstRelevantPhase.items.length,
		);
	}

	// No updates to do, just return the existing phases
	if (!normalizedPropertyUpdates?.length && !cancelAt) {
		if (!existingPhases) {
			throw new Error("Nothing to schedule and no existing phases");
		}
		return existingPhases.map((phase) =>
			getPhaseUpdateParamsFromExistingPhase(phase, {
				discounts: resolvePhaseDiscounts(phase, activeDiscounts),
			}),
		);
	}

	// Sort property updates in chronological order
	normalizedPropertyUpdates?.sort((a, b) => a.scheduled_at - b.scheduled_at);

	// Step 1: Build a list of all required phases, with their start_date and end_date.

	const newPhases = buildPhaseListFromExistingPhasesAndPropertyUpdates(
		existingPhases ?? [],
		normalizedPropertyUpdates ?? [],
		cancelAt,
		end_behavior,
		activeDiscounts,
	);

	// Step 2: Apply property changes on the correct phases

	const phasesWithUpdatedProperties = applyPropertyUpdatesOnNewPhases(
		newPhases,
		normalizedPropertyUpdates ?? [],
	);

	// Step 4: Remove past phases

	const filteredPhases = removePastPhases(phasesWithUpdatedProperties);

	// Step 5: Merge identical adjacent phases

	const finalPhases = mergeAdjacentPhaseUpdates(filteredPhases);

	assertHasNoPastPhases(finalPhases);
	assertPhasesAreContinuous(finalPhases);

	return finalPhases;
}
