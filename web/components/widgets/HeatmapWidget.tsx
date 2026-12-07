"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import * as d3 from "d3";
import { apiGet } from "../../lib/api";
import { useTerminal } from "../../store/terminal";

type Cell = { symbol: string; name: string | null; sector: string; marketCap: number | null; changePercent: number | null };

export default function HeatmapWidget() {
  const ref = useRef<HTMLDivElement>(null);
  const setActiveSymbol = useTerminal((s) => s.setActiveSymbol);
  const [market, setMarket] = useState<"us" | "eu">("us");
  const { data, error } = useQuery({
    queryKey: ["heatmap", market],
    queryFn: () => apiGet<Cell[]>(`/api/heatmap?market=${market}`),
    refetchInterval: 3_000,
  });

  useEffect(() => {
    const el = ref.current;
    if (!el || !data) return;

    const render = () => {
      const width = el.clientWidth;
      const height = el.clientHeight;
      if (width === 0 || height === 0) return;
      el.innerHTML = "";

      const valid = data.filter((d) => d.marketCap && d.changePercent !== null);
      type Node = { name: string; children?: Node[]; data?: Cell };
      const root = d3
        .hierarchy<Node>({
          name: "root",
          children: [...d3.group(valid, (d) => d.sector)].map(([sector, items]) => ({
            name: sector,
            children: items.map((d) => ({ name: d.symbol, data: d })),
          })),
        })
        .sum((d) => d.data?.marketCap ?? 0)
        .sort((a, b) => (b.value ?? 0) - (a.value ?? 0));

      const laid = d3.treemap<Node>().size([width, height]).paddingInner(1).paddingTop(12)(root);
      // Every leaf wraps a Cell that passed `valid`, so changePercent is set.
      const cell = (d: d3.HierarchyRectangularNode<Node>) => d.data.data as Cell & { changePercent: number };

      const color = (chg: number) => {
        const clamped = Math.max(-3, Math.min(3, chg));
        return clamped >= 0
          ? d3.interpolateRgb("#1a1a1a", "#00c853")(clamped / 3)
          : d3.interpolateRgb("#1a1a1a", "#ff3d3d")(-clamped / 3);
      };

      const svg = d3.select(el).append("svg").attr("width", width).attr("height", height);

      // Clip each sector label to its own column so long names never bleed
      // into the neighboring sector (the visible cause of overlapping text).
      const sectorClipId = (name: string) => `sector-clip-${name.replace(/[^a-zA-Z0-9]/g, "")}`;

      svg
        .selectAll("clipPath.sector-clip")
        .data(laid.children ?? [])
        .join("clipPath")
        .attr("class", "sector-clip")
        .attr("id", (d) => sectorClipId(d.data.name))
        .append("rect")
        .attr("x", (d) => d.x0)
        .attr("y", (d) => d.y0)
        .attr("width", (d) => Math.max(0, d.x1 - d.x0 - 4))
        .attr("height", 12);

      svg
        .selectAll("text.sector")
        .data((laid.children ?? []).filter((d) => d.x1 - d.x0 > 20))
        .join("text")
        .attr("class", "sector")
        .attr("x", (d) => d.x0 + 3)
        .attr("y", (d) => d.y0 + 9)
        .attr("clip-path", (d) => `url(#${sectorClipId(d.data.name)})`)
        .attr("fill", "#808080")
        .attr("font-size", 8)
        .text((d) => d.data.name.toUpperCase());

      const leaf = svg
        .selectAll("g.leaf")
        .data(laid.leaves())
        .join("g")
        .attr("class", "leaf")
        .attr("transform", (d) => `translate(${d.x0},${d.y0})`)
        .style("cursor", "pointer")
        .on("click", (_e, d) => setActiveSymbol(cell(d).symbol));

      leaf
        .append("rect")
        .attr("width", (d) => Math.max(0, d.x1 - d.x0))
        .attr("height", (d) => Math.max(0, d.y1 - d.y0))
        .attr("fill", (d) => color(cell(d).changePercent))
        .append("title")
        .text((d) => `${cell(d).symbol} ${cell(d).name ?? ""}: ${cell(d).changePercent?.toFixed(2)}%`);

      leaf
        .filter((d) => d.x1 - d.x0 > 32 && d.y1 - d.y0 > 18)
        .append("text")
        .attr("x", 3)
        .attr("y", 11)
        .attr("fill", "#fff")
        .attr("font-size", 9)
        .attr("font-weight", "bold")
        .text((d) => cell(d).symbol);

      leaf
        .filter((d) => d.x1 - d.x0 > 40 && d.y1 - d.y0 > 30)
        .append("text")
        .attr("x", 3)
        .attr("y", 22)
        .attr("fill", "#ddd")
        .attr("font-size", 8)
        .text((d) => `${cell(d).changePercent >= 0 ? "+" : ""}${cell(d).changePercent.toFixed(2)}%`);
    };

    render();
    const obs = new ResizeObserver(render);
    obs.observe(el);
    return () => obs.disconnect();
  }, [data, setActiveSymbol]);

  return (
    <div className="flex flex-col h-full">
      <div className="flex gap-1 p-1 shrink-0">
        {(["us", "eu"] as const).map((m) => (
          <button key={m} className={`term-btn ${market === m ? "active" : ""}`} onClick={() => setMarket(m)}>
            {m.toUpperCase()}
          </button>
        ))}
      </div>
      <div className="flex-1 min-h-0">
        {error ? (
          <div className="p-2 down">Error: {(error as Error).message}</div>
        ) : !data ? (
          <div className="p-2 dim">Loading heatmap…</div>
        ) : (
          <div ref={ref} className="w-full h-full" />
        )}
      </div>
    </div>
  );
}
