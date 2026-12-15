"use client";

import { useQuery } from "@tanstack/react-query";
import { driver, type PopoverDOM } from "driver.js";
import "driver.js/dist/driver.css";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { settingsHref } from "../../lib/settingsPage";
import { aiAvailabilityQuery } from "../../lib/aiAvailability";
import { useDisabledPlugins } from "../../lib/pluginAvailability";
import { activePluginTourSteps, useSeenTourSteps } from "../../lib/pluginTourSteps";
import { TOUR_MARKER, tourCard, tourSelector, tourSteps, type TourStep } from "../../lib/tour";
import { useMarker } from "../../lib/useMarker";
import { useTerminal } from "../../store/terminal";

/** How long "Add it now" waits for the new widget to appear before pointing at it anyway. */
const ADD_WAIT_MS = 3000;

function findTarget(step: TourStep): Element | null {
  return document.querySelector(tourSelector(step.target));
}

/** Calls `then` once the step's target is in the page, or after ADD_WAIT_MS. Returns a cancel. */
function whenOnScreen(step: TourStep, then: () => void): () => void {
  const until = Date.now() + ADD_WAIT_MS;
  let frame = 0;
  const check = () => {
    if (findTarget(step) || Date.now() > until) then();
    else frame = requestAnimationFrame(check);
  };
  frame = requestAnimationFrame(check);
  return () => cancelAnimationFrame(frame);
}

function actionButton(label: string, onClick: (button: HTMLButtonElement) => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "driver-popover-footer-btn ot-tour-action";
  button.textContent = label;
  button.addEventListener("click", () => onClick(button));
  return button;
}

/**
 * The Tour (ADR-0010, eodgooch/OpenTerminal#175): a driver.js walkthrough of the workspace, run while the
 * store's tourOpen is set (the wizard's "Take the tour", the user menu's Tour, or the palette's
 * "Take the tour"). Steps come from lib/tour.ts. Finishing or dismissing it sets the
 * tour.completedAt marker.
 *
 * It never changes the workspace on its own: a step whose target isn't on screen shows a
 * centered card, and only that card's "Add it now" adds the widget.
 */
export default function Tour() {
  const open = useTerminal((s) => s.tourOpen);
  const setTourOpen = useTerminal((s) => s.setTourOpen);
  const addWidget = useTerminal((s) => s.addWidget);
  const router = useRouter();
  const goToSettings = () => router.push(settingsHref("ai"));
  const { complete } = useMarker(TOUR_MARKER);
  // Whether the User's AI can answer (#69). Only a definite "available: false" says AI is off, so a
  // slow or failed status call never claims it.
  const { data: ai } = useQuery(aiAvailabilityQuery);

  // Read when each card renders, so the effect below doesn't restart the Tour when they change.
  const latest = useRef({ aiConfigured: true, complete, addWidget, goToSettings, setTourOpen });
  latest.current = { aiConfigured: ai?.available !== false, complete, addWidget, goToSettings, setTourOpen };

  useEffect(() => {
    if (!open) return;
    // Switched-on Plugins' steps go between the AI and TopBar steps (eodgooch/OpenTerminal#178). Read as the Tour
    // starts: which Plugins are on is known once per page load.
    const pluginSteps = activePluginTourSteps(useDisabledPlugins.getState().disabled);
    const steps = tourSteps(pluginSteps);
    let cancelWait: (() => void) | undefined;
    // Set when React tears the Tour down (unmount, or Strict Mode's rehearsal), which is
    // neither finishing nor dismissing it.
    let tornDown = false;

    const tour = driver({
      popoverClass: "ot-tour",
      showProgress: true,
      progressText: "{{current}} of {{total}}",
      overlayOpacity: 0.7,
      steps: steps.map((step) => ({
        // Looked up each time the step shows, so a widget added by "Add it now" is found.
        // No element gives driver.js's centered popover.
        element: () => findTarget(step) as Element,
        popover: {
          title: step.title,
          description: step.body,
          onPopoverRender: (popover: PopoverDOM) => renderCard(step, popover),
        },
      })),
      onDestroyed: () => {
        cancelWait?.();
        if (tornDown) return;
        latest.current.complete();
        // Clears the user menu's "new tour steps" dot for the Plugin steps this Tour ran.
        useSeenTourSteps.getState().markSeen(pluginSteps.map((s) => s.id));
        latest.current.setTourOpen(false);
      },
    });

    function renderCard(step: TourStep, popover: PopoverDOM) {
      const { aiConfigured } = latest.current;
      const card = tourCard(step, { onScreen: findTarget(step) !== null, aiConfigured });
      popover.title.textContent = card.title;
      popover.description.textContent = card.body;
      const { addWidget: widget, openSettings } = card;
      if (openSettings) {
        popover.footerButtons.prepend(
          actionButton("Open Settings", () => {
            tour.destroy();
            latest.current.goToSettings();
          })
        );
      }
      if (widget) {
        popover.footerButtons.prepend(
          actionButton("Add it now", (button) => {
            // Once only, so a slow render can't lead to a second widget.
            button.disabled = true;
            const index = tour.getActiveIndex();
            latest.current.addWidget(widget);
            cancelWait?.();
            cancelWait = whenOnScreen(step, () => {
              if (index !== undefined && tour.isActive()) tour.moveTo(index);
            });
          })
        );
      }
    }

    // Started after the event that opened it: driver.js focuses its Next button, so an Enter
    // that ran the palette command would otherwise press Next too and skip the first step.
    const start = setTimeout(() => tour.drive());
    return () => {
      tornDown = true;
      clearTimeout(start);
      cancelWait?.();
      if (tour.isActive()) tour.destroy();
    };
  }, [open]);

  return null;
}
