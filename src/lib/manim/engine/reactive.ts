import type { Point } from "./scene";

export type ParamValue = number | Point | string | boolean;
export type ParamKind = "number" | "point" | "color" | "boolean";

export interface ParamMeta {
    readonly id?: string;
    readonly label?: string;
    readonly min?: number;
    readonly max?: number;
    readonly step?: number;
    readonly interactive?: boolean;
    readonly slider?: boolean;
}

export interface ParamDescriptor<T extends ParamValue = ParamValue> {
    readonly id: string;
    readonly initial: T;
    readonly kind: ParamKind;
    readonly label?: string;
    readonly min?: number;
    readonly max?: number;
    readonly step?: number;
    readonly interactive: boolean;
    readonly slider?: boolean;
}

export interface Param<T extends ParamValue = ParamValue> extends ParamDescriptor<T> {
    (): T;
}

export type ParamOverrides = Readonly<Record<string, ParamValue>>;

export interface SampleContext {
    readonly time: number;
    readonly values?: Readonly<Record<string, ParamValue>>;
    readonly overrides?: ParamOverrides;
    readonly valuesAt?: (time: number) => Readonly<Record<string, ParamValue>>;
}

let nextParamIndex = 0;
let activeContext: SampleContext | undefined;

function inferKind(initial: ParamValue): ParamKind {
    if (typeof initial === "number") {
        if (!Number.isFinite(initial)) throw new RangeError("Numeric parameter initial value must be finite.");
        return "number";
    }
    if (typeof initial === "boolean") return "boolean";
    if (typeof initial === "string") return "color";
    if (
        Array.isArray(initial) &&
        initial.length === 2 &&
        typeof initial[0] === "number" &&
        typeof initial[1] === "number" &&
        Number.isFinite(initial[0]) &&
        Number.isFinite(initial[1])
    ) {
        return "point";
    }
    throw new TypeError("Parameter initial value must be a finite number, 2D Point, color string, or boolean.");
}

export function cloneParamValue<T extends ParamValue>(value: T): T {
    return (Array.isArray(value) ? [value[0], value[1]] : value) as T;
}

export function freezeParamDescriptor<T extends ParamValue>(descriptor: ParamDescriptor<T>): ParamDescriptor<T> {
    const initial = Array.isArray(descriptor.initial)
        ? (Object.freeze([descriptor.initial[0], descriptor.initial[1]] as const) as unknown as T)
        : descriptor.initial;
    const plain: ParamDescriptor<T> = {
        id: descriptor.id,
        initial,
        kind: descriptor.kind,
        ...(descriptor.label !== undefined ? { label: descriptor.label } : {}),
        ...(descriptor.min !== undefined ? { min: descriptor.min } : {}),
        ...(descriptor.max !== undefined ? { max: descriptor.max } : {}),
        ...(descriptor.step !== undefined ? { step: descriptor.step } : {}),
        interactive: Boolean(descriptor.interactive),
        ...(descriptor.slider !== undefined ? { slider: Boolean(descriptor.slider) } : {}),
    };
    return Object.freeze(plain);
}

export function paramDescriptor<T extends ParamValue>(p: Param<T>): ParamDescriptor<T> {
    return freezeParamDescriptor({
        id: p.id,
        initial: p.initial,
        kind: p.kind,
        label: p.label,
        min: p.min,
        max: p.max,
        step: p.step,
        interactive: p.interactive,
        slider: p.slider,
    });
}

export function param<T extends ParamValue>(initial: T, meta?: ParamMeta): Param<T> {
    const kind = inferKind(initial);
    const id = meta?.id ?? `param_${++nextParamIndex}`;
    if (typeof id !== "string" || !id.trim()) {
        throw new Error("Parameter id must be a non-empty string.");
    }
    if (meta?.min !== undefined && !Number.isFinite(meta.min)) throw new RangeError("Parameter min must be finite.");
    if (meta?.max !== undefined && !Number.isFinite(meta.max)) throw new RangeError("Parameter max must be finite.");
    if (meta?.step !== undefined && (!Number.isFinite(meta.step) || meta.step <= 0)) {
        throw new RangeError("Parameter step must be finite and positive.");
    }
    const storedInitial = (
        Array.isArray(initial) ? Object.freeze([initial[0], initial[1]] as const) : initial
    ) as T;
    const interactive = Boolean(
        meta?.interactive ?? (meta?.label !== undefined || meta?.min !== undefined || meta?.max !== undefined),
    );

    const read = (() => {
        const ctx = activeContext;
        if (ctx) {
            if (ctx.overrides && Object.hasOwn(ctx.overrides, id)) {
                return cloneParamValue(ctx.overrides[id] as T);
            }
            if (ctx.values && Object.hasOwn(ctx.values, id)) {
                return cloneParamValue(ctx.values[id] as T);
            }
        }
        return cloneParamValue(storedInitial);
    }) as Param<T>;

    Object.defineProperties(read, {
        id: { value: id, enumerable: true },
        initial: { value: storedInitial, enumerable: true },
        kind: { value: kind, enumerable: true },
        label: { value: meta?.label, enumerable: meta?.label !== undefined },
        min: { value: meta?.min, enumerable: meta?.min !== undefined },
        max: { value: meta?.max, enumerable: meta?.max !== undefined },
        step: { value: meta?.step, enumerable: meta?.step !== undefined },
        interactive: { value: interactive, enumerable: true },
        slider: {
            value: meta?.slider !== undefined ? Boolean(meta.slider) : undefined,
            enumerable: meta?.slider !== undefined,
        },
    });
    return read;
}

export function withSampleContext<T>(context: SampleContext, fn: () => T): T {
    const previous = activeContext;
    activeContext = context;
    try {
        return fn();
    } finally {
        activeContext = previous;
    }
}

export function sampleTime(): number {
    return activeContext?.time ?? 0;
}

export function withSampleTime<T>(time: number, fn: () => T): T {
    const ctx = activeContext;
    if (!ctx) return withSampleContext({ time }, fn);
    const values = ctx.valuesAt ? ctx.valuesAt(time) : ctx.values;
    return withSampleContext({ ...ctx, time, values }, fn);
}

export function withParamOverrides<T>(overrides: ParamOverrides, fn: () => T): T {
    const ctx = activeContext;
    if (!ctx) return withSampleContext({ time: 0, overrides }, fn);
    return withSampleContext(
        { ...ctx, overrides: ctx.overrides ? { ...ctx.overrides, ...overrides } : overrides },
        fn,
    );
}
