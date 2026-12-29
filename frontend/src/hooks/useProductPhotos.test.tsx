import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { strToU8, zipSync } from "fflate";
import { api, SESSION_CHANGED_CODE } from "@/lib/api";
import { applyOrganizationScope } from "@/lib/organizationScope";
import { reducePhoto } from "@/lib/product-photos/reduce";
import { PhotoError } from "@/lib/product-photos/zip";
import { ProductPhotosCard } from "@/components/product-photos/ProductPhotosCard";

const auth = vi.hoisted(() => ({
  user: null as { id: string; organizationId: string; role?: string } | null,
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => auth }));
vi.mock("@/lib/api", async () => ({
  ...(await vi.importActual<typeof import("@/lib/api")>("@/lib/api")),
  api: { post: vi.fn() },
}));
vi.mock("@/lib/product-photos/reduce", () => ({ reducePhoto: vi.fn() }));

const post = vi.mocked(api.post);
const reduce = vi.mocked(reducePhoto);

interface Sent {
  names: string[];
  ids: string[];
  replace: string;
  signal: AbortSignal;
}

/** Every upload request, as the server receives it. */
let sent: Sent[];
type Answer = (request: Sent, number: number) => unknown;
let answer: Answer;

const saved: Answer = ({ ids }) => ({
  data: { results: ids.map((productId) => ({ productId, status: "saved", imageUrl: "u" })) },
});

const httpError = (status?: number, data?: unknown, headers: object = {}) => ({
  isAxiosError: true,
  response: status ? { status, data, headers } : undefined,
});

/** A product per file name; those starting with HAS already have a photo. */
function matchOf(name: string) {
  const code = name.replace(/\.[^.]+$/, "");
  return code.startsWith("NO")
    ? { name, reason: "NOT_FOUND", message: `No hay un producto con «${code}».` }
    : {
        name,
        product: { id: `id-${code}`, name: code, sku: code, hasImage: code.startsWith("HAS") },
      };
}

function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const tick = (ms = 0) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const settle = () => tick(120_000);

const click = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await tick();
};

const photos = (count: number, prefix = "P") =>
  Array.from({ length: count }, (_, index) => `${prefix}-${index + 1}.jpg`);

async function choose(files: Array<string | File>, label = "Elegir fotos") {
  fireEvent.change(screen.getByLabelText(label), {
    target: {
      files: files.map((file) => (typeof file === "string" ? new File(["x"], file) : file)),
    },
  });
  await settle();
}

let queryClient: QueryClient;
function renderCard() {
  queryClient = new QueryClient();
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      <ProductPhotosCard />
    </QueryClientProvider>
  );
  const view = render(tree());
  return { ...view, redraw: () => view.rerender(tree()) };
}

const status = () => screen.getByRole("status");
const uploadsOf = (requests: Sent[]) => requests.flatMap((request) => request.ids);
const all = (count: number) => photos(count).map((name) => `id-${name.slice(0, -4)}`);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  // jsdom's Blob cannot be read as bytes; every browser's can.
  if (!Blob.prototype.arrayBuffer) {
    Blob.prototype.arrayBuffer = function () {
      return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.readAsArrayBuffer(this);
      });
    };
  }
  auth.user = { id: "u", organizationId: "a" };
  sent = [];
  answer = saved;
  localStorage.clear();
  reduce.mockReset().mockImplementation(async (blob, name) => ({ blob, name }));
  post.mockReset().mockImplementation((async (
    url: string,
    body: unknown,
    config: { signal: AbortSignal },
  ) => {
    if (url === "/products/images/match") {
      return { data: { results: (body as { names: string[] }).names.map(matchOf) } };
    }
    const form = body as FormData;
    const request: Sent = {
      names: form.getAll("files").map((file) => (file as File).name),
      ids: JSON.parse(form.get("productIds") as string),
      replace: form.get("replace") as string,
      signal: config.signal,
    };
    sent.push(request);
    return answer(request, sent.length);
  }) as typeof api.post);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Fotos de productos: review", () => {
  it("shows what will be uploaded and why the rest will not, before sending anything", async () => {
    renderCard();

    await choose(["A.jpg", "HAS.jpg", "NO.jpg", "A.png", "lista.txt"]);

    expect(screen.getByRole("heading", { name: "Revisión de las fotos" })).toHaveFocus();
    expect(screen.getByTestId("photos-to-upload")).toHaveTextContent("1");
    expect(screen.getByTestId("photos-with-photo")).toHaveTextContent("1");
    expect(screen.getByTestId("photos-left-out")).toHaveTextContent("3");
    expect(screen.getByText("No hay un producto con «NO».")).toBeInTheDocument();
    expect(screen.getByText("«A» tiene otra foto: se usa «A.jpg».")).toBeInTheDocument();
    expect(screen.getByText("No es una imagen.")).toBeInTheDocument();
    expect(status()).toHaveTextContent("Revisión lista: 1 foto para subir.");
    expect(screen.getByRole("button", { name: "Subir 1 foto" })).toBeEnabled();
    expect(sent).toEqual([]);
    expect(post.mock.calls.map(([url, body]) => [url, body])).toEqual([
      ["/products/images/match", { names: ["A.jpg", "HAS.jpg", "NO.jpg", "A.png"] }],
    ]);
  });

  it("uploads the photos of products that have one only when replacing", async () => {
    renderCard();
    await choose(["A.jpg", "HAS.jpg"]);
    expect(screen.getByRole("radio", { name: "Solo las que faltan" })).toBeChecked();

    fireEvent.click(screen.getByRole("radio", { name: "Reemplazar las que ya tienen" }));
    await click("Subir 2 fotos");
    await settle();

    expect(sent.map(({ names, ids, replace }) => ({ names, ids, replace }))).toEqual([
      { names: ["A.jpg", "HAS.jpg"], ids: ["id-A", "id-HAS"], replace: "true" },
    ]);
  });

  it("asks about the names 200 at a time", async () => {
    renderCard();

    await choose(photos(201));

    expect(post.mock.calls.map(([, body]) => (body as { names: string[] }).names.length)).toEqual([
      200, 1,
    ]);
    expect(screen.getByRole("button", { name: "Subir 201 fotos" })).toBeEnabled();
  });

  it("says why there is nothing to upload", async () => {
    renderCard();

    await choose(["HAS.jpg"]);

    expect(screen.getByRole("button", { name: "Subir 0 fotos" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Subir 0 fotos" })).toHaveAccessibleDescription(
      "No hay fotos para subir: para cambiar las que ya hay, elige «Reemplazar las que ya tienen».",
    );
  });

  it("shows that photos are not configured", async () => {
    post.mockRejectedValue(
      httpError(503, { message: "El almacenamiento de fotos no está configurado." }),
    );
    renderCard();

    await choose(["A.jpg"]);

    expect(screen.getByRole("alert")).toHaveTextContent(
      "El almacenamiento de fotos no está configurado.",
    );
    expect(screen.getByLabelText("Elegir fotos")).toBeInTheDocument();
  });

  it("says why a selection cannot be read, without asking the server", async () => {
    renderCard();

    await choose([new File(["nada"], "a.zip")], "Elegir ZIP");

    expect(screen.getByRole("alert")).toHaveTextContent("está dañado o no es un ZIP");
    expect(post).not.toHaveBeenCalled();
  });

  it("takes dropped files", async () => {
    renderCard();

    fireEvent.drop(screen.getByTestId("photos-dropzone"), {
      dataTransfer: { files: [new File(["x"], "A.jpg")] },
    });
    await settle();

    expect(screen.getByRole("button", { name: "Subir 1 foto" })).toBeEnabled();
  });
});

describe("Fotos de productos: upload", () => {
  it("opens the ZIP and sends at most 10 files a request", async () => {
    renderCard();
    const zip = zipSync(Object.fromEntries(photos(21).map((name) => [name, strToU8("x")])));
    await choose([new File([zip as Uint8Array<ArrayBuffer>], "a.zip")], "Elegir ZIP");

    await click("Subir 21 fotos");
    await settle();

    expect(sent.map((request) => request.ids.length)).toEqual([10, 10, 1]);
    expect(uploadsOf(sent).sort()).toEqual(all(21).sort());
    expect(sent[0].replace).toBe("false");
    expect(screen.getByRole("heading", { name: "Carga terminada" })).toHaveFocus();
    expect(status()).toHaveTextContent("Carga terminada: 21 guardadas.");
  });

  it("keeps a request within 4 MB", async () => {
    reduce.mockImplementation(async (_, name) => ({
      blob: new File([new Uint8Array(1.5 * 1024 * 1024)], name),
      name,
    }));
    renderCard();
    await choose(photos(5));

    await click("Subir 5 fotos");
    await settle();

    expect(sent.map((request) => request.ids.length)).toEqual([2, 2, 1]);
  });

  it("never has more than two requests at once", async () => {
    const waiting: Array<() => void> = [];
    answer = (request) => {
      const gate = deferred();
      waiting.push(() => gate.resolve(saved(request, 0)));
      return gate.promise;
    };
    renderCard();
    await choose(photos(40));

    await click("Subir 40 fotos");
    await settle();
    expect(sent).toHaveLength(2);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");

    waiting[0]();
    await settle();
    expect(sent).toHaveLength(3);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "10");
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuemax", "40");
    // The counts change; what is announced does not.
    expect(status()).toHaveTextContent("Subiendo 40 fotos.");
  });

  it("spaces its requests and waits as long as the server asks on 429", async () => {
    answer = (request, number) => {
      if (number === 1) throw httpError(429, {}, { "retry-after": "30" });
      return saved(request, number);
    };
    renderCard();
    await choose(photos(20));

    await click("Subir 20 fotos");
    await tick(2000);
    // The second group was held back too.
    expect(sent).toHaveLength(1);
    await tick(27_000);
    expect(sent).toHaveLength(1);
    await tick(1500);
    expect(sent.length).toBeGreaterThan(1);
    await settle();

    expect(sent).toHaveLength(3);
    expect(uploadsOf(sent.slice(1)).sort()).toEqual(all(20).sort());
    expect(status()).toHaveTextContent("Carga terminada: 20 guardadas.");
  });

  it("starts no more than one request every 750 ms", async () => {
    renderCard();
    await choose(photos(40));

    await click("Subir 40 fotos");
    await tick(700);
    expect(sent).toHaveLength(1);
    await tick(800);
    expect(sent).toHaveLength(3);
  });

  it("finishes the groups in flight on stop, and retries only the rest", async () => {
    const gates = [deferred(), deferred()];
    answer = (request, number) =>
      number <= 2 ? gates[number - 1].promise : saved(request, number);
    renderCard();
    await choose(photos(40));
    await click("Subir 40 fotos");
    await tick(2000);

    await click("Detener");
    expect(screen.getByRole("button", { name: "Deteniendo…" })).toBeDisabled();
    gates[0].resolve(saved(sent[0], 1));
    gates[1].resolve({
      data: {
        results: sent[1].ids.map((productId, index) => ({
          productId,
          status: index === 0 ? "failed" : "skipped",
          message: index === 0 ? "No se pudo guardar la foto." : "El producto ya tiene foto.",
        })),
      },
    });
    await settle();

    expect(sent).toHaveLength(2);
    expect(screen.getByRole("heading", { name: "Carga detenida" })).toHaveFocus();
    expect(status()).toHaveTextContent(
      "Carga detenida: 10 guardadas, 9 ya tenían foto, 1 con error, 20 sin enviar.",
    );
    expect(screen.getByText("No se pudo guardar la foto.")).toBeInTheDocument();

    await click("Reintentar 21 fotos");
    await settle();

    const retried = uploadsOf(sent.slice(2));
    expect(retried.sort()).toEqual([sent[1].ids[0], ...all(40).slice(20)].sort());
    expect(status()).toHaveTextContent("Carga terminada: 31 guardadas, 9 ya tenían foto.");
    expect(screen.queryByRole("button", { name: /Reintentar/ })).toBeNull();
  });

  it("stops after three failed groups in a row, and says so", async () => {
    answer = () => {
      throw httpError();
    };
    renderCard();
    await choose(photos(60));

    await click("Subir 60 fotos");
    await settle();

    // Two at a time: a fourth may already be out when the third fails.
    expect(sent.length).toBeLessThanOrEqual(4);
    expect(screen.getByRole("heading", { name: "Carga detenida" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Tres grupos seguidos fallaron, así que la carga se detuvo. Revisa la conexión y reintenta.",
    );

    answer = saved;
    const before = sent.length;
    await click("Reintentar 60 fotos");
    await settle();
    expect(uploadsOf(sent.slice(before)).sort()).toEqual(all(60).sort());
  });

  it("keeps going after a failed group and marks its photos", async () => {
    answer = (request, number) => {
      if (number % 2) throw httpError(500, { message: "Internal server error" });
      return saved(request, number);
    };
    renderCard();
    await choose(photos(50));

    await click("Subir 50 fotos");
    await settle();

    expect(sent).toHaveLength(5);
    expect(status()).toHaveTextContent("Carga terminada: 20 guardadas, 30 con error.");
  });

  it("stops at once when photos are not configured", async () => {
    answer = () => {
      throw httpError(503, { message: "El almacenamiento de fotos no está configurado." });
    };
    renderCard();
    await choose(photos(60));

    await click("Subir 60 fotos");
    await settle();

    expect(sent.length).toBeLessThanOrEqual(2);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "El almacenamiento de fotos no está configurado.",
    );
    expect(status()).toHaveTextContent("60 sin enviar");
  });

  it("stops when another person signed in in this browser", async () => {
    answer = () => {
      throw httpError(412, {
        code: SESSION_CHANGED_CODE,
        message: "Otra persona inició sesión en este navegador. Esto no se envió.",
      });
    };
    renderCard();
    await choose(photos(60));

    await click("Subir 60 fotos");
    await settle();

    expect(sent.length).toBeLessThanOrEqual(2);
    expect(screen.getByRole("alert")).toHaveTextContent("Otra persona inició sesión");
  });

  it("reports a photo the browser cannot read and never retries it", async () => {
    reduce.mockImplementation(async (blob, name) => {
      if (name === "B.heic") throw new PhotoError("Este navegador no puede leer fotos HEIC.");
      return { blob, name };
    });
    renderCard();
    await choose(["A.jpg", "B.heic"]);

    await click("Subir 2 fotos");
    await settle();

    expect(uploadsOf(sent)).toEqual(["id-A"]);
    expect(screen.getByText("B.heic")).toBeInTheDocument();
    expect(screen.getByText("Este navegador no puede leer fotos HEIC.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Reintentar/ })).toBeNull();
  });

  it("marks the products stale when photos were saved", async () => {
    renderCard();
    queryClient.setQueryData(["products", "list"], []);
    await choose(["A.jpg"]);
    expect(queryClient.getQueryState(["products", "list"])?.isInvalidated).toBe(false);

    await click("Subir 1 foto");
    await settle();

    expect(queryClient.getQueryState(["products", "list"])?.isInvalidated).toBe(true);
  });

  it("warns before closing the page only while uploading", async () => {
    const gate = deferred();
    answer = () => gate.promise;
    const leaving = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    renderCard();
    await choose(["A.jpg"]);
    expect(leaving()).toBe(false);

    await click("Subir 1 foto");
    expect(leaving()).toBe(true);
    expect(
      screen.getByText(/No salgas de esta pantalla mientras sube: la carga se detiene/),
    ).toBeInTheDocument();

    gate.resolve(saved(sent[0], 1));
    await settle();
    expect(leaving()).toBe(false);
  });

  it("goes back to choosing, with the focus on the first choice", async () => {
    renderCard();
    await choose(["A.jpg"]);

    await click("Elegir otras fotos");

    expect(screen.getByLabelText("Elegir ZIP")).toHaveFocus();
  });
});

describe("Fotos de productos: session", () => {
  async function uploading() {
    const gates: Array<() => void> = [];
    answer = (request) => {
      const gate = deferred();
      gates.push(() => gate.resolve(saved(request, 0)));
      return gate.promise;
    };
    const view = renderCard();
    await choose(photos(40));
    await click("Subir 40 fotos");
    await tick(2000);
    expect(sent).toHaveLength(2);
    return { view, finish: () => gates.forEach((resolve) => resolve()) };
  }

  const expectAborted = async (finish: () => void) => {
    expect(sent.every((request) => request.signal.aborted)).toBe(true);
    finish();
    await settle();
    expect(sent).toHaveLength(2);
  };

  it("aborts and forgets everything on logout", async () => {
    const { view, finish } = await uploading();

    auth.user = null;
    view.redraw();

    await expectAborted(finish);
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getByLabelText("Elegir fotos")).toBeInTheDocument();
  });

  it("aborts and forgets everything when the organization changes", async () => {
    auth.user = { id: "u", organizationId: "", role: "SUPER_ADMIN" };
    localStorage.setItem("selectedOrganizationId", "a");
    const { finish } = await uploading();

    act(() => {
      applyOrganizationScope(queryClient, "b");
    });

    await expectAborted(finish);
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getByLabelText("Elegir fotos")).toBeInTheDocument();
  });

  it("never sends a group once the stored organization is another", async () => {
    auth.user = { id: "u", organizationId: "", role: "SUPER_ADMIN" };
    localStorage.setItem("selectedOrganizationId", "a");
    const { finish } = await uploading();

    // Changed by another tab before this one hears of it.
    localStorage.setItem("selectedOrganizationId", "b");
    finish();
    await settle();

    expect(sent).toHaveLength(2);
  });

  it("stops cleanly when the screen is left", async () => {
    const { view, finish } = await uploading();

    view.unmount();

    await expectAborted(finish);
  });
});
