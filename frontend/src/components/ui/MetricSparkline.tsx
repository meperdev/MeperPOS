import { Area, AreaChart } from "recharts";

/**
 * Tiny axis-less area chart used as a KPI sparkline. It sets a percentage width
 * directly on the chart (instead of wrapping it in a ResponsiveContainer) so it
 * stays fluid without needing a ResizeObserver — which jsdom does not provide.
 *
 * It lives apart from `MetricCard`, which loads it on demand: cards without a
 * sparkline never download Recharts.
 */
export function MetricSparkline({ values, color }: { values: number[]; color: string }) {
  const data = values.map((value, index) => ({ index, value }));

  return (
    <div
      data-testid="metric-sparkline"
      aria-hidden="true"
      className="mt-2 h-8 w-full"
    >
      <AreaChart
        width="100%"
        height={32}
        data={data}
        margin={{ top: 2, right: 0, bottom: 0, left: 0 }}
        style={{ pointerEvents: "none" }}
      >
        <Area
          type="monotone"
          dataKey="value"
          stroke={color}
          strokeWidth={2}
          fill={color}
          fillOpacity={0.12}
          dot={false}
          activeDot={false}
          isAnimationActive={false}
        />
      </AreaChart>
    </div>
  );
}
