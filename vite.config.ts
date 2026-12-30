import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";

const host = process.env.TAURI_DEV_HOST;

const LOCALE_FILE_RE = /\/src\/locales\/(de|en|es|fr|pt|zh|ja)\.json$/;
const PANEL_MODULES = {
  commit: "/src/components/repo/commit/commit-panel.tsx",
  history: "/src/components/repo/layout/repo-details.tsx",
  workspace: "/src/components/repo/workspace/repo-workspace.tsx",
  inspect: "/src/components/repo/commit/commit-inspect-detail.tsx",
} as const;

/**
 * Injects a tiny inline head script into production index.html that emits
 * <link rel="modulepreload"> for the persisted locale and (when a repo is open)
 * the persisted initial panel, eliminating the serial waterfall caused by
 * i18n.ts's top-level await before routes/index.tsx can preload the panel.
 */
function startupModulePreloadPlugin(): Plugin {
  return {
    name: "l8git-startup-modulepreload",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        const bundle = ctx.bundle;
        if (!bundle) return html;

        const chunksByFile = new Map<string, { fileName: string; facadeModuleId: string | null; isEntry: boolean; imports: string[] }>();
        for (const item of Object.values(bundle)) {
          if (item.type === "chunk") {
            chunksByFile.set(item.fileName, item);
          }
        }

        const collectTransitive = (startFile: string, out: Set<string>) => {
          if (out.has(startFile)) return;
          out.add(startFile);
          const chunk = chunksByFile.get(startFile);
          if (!chunk) return;
          for (const dep of chunk.imports) collectTransitive(dep, out);
        };

        const initialFiles = new Set<string>();
        for (const chunk of chunksByFile.values()) {
          if (chunk.isEntry) collectTransitive(chunk.fileName, initialFiles);
        }

        const locales: Record<string, string> = {};
        const panels: Record<string, string[]> = {};

        for (const chunk of chunksByFile.values()) {
          const facade = chunk.facadeModuleId?.replace(/\\/g, "/") ?? "";
          const localeMatch = LOCALE_FILE_RE.exec(facade);
          if (localeMatch) {
            locales[localeMatch[1]] = `/${chunk.fileName}`;
            continue;
          }
          for (const [panelKey, suffix] of Object.entries(PANEL_MODULES)) {
            if (facade.endsWith(suffix)) {
              const files = new Set<string>();
              collectTransitive(chunk.fileName, files);
              panels[panelKey] = [...files]
                .filter((file) => !initialFiles.has(file))
                .map((file) => `/${file}`);
            }
          }
        }

        if (Object.keys(locales).length === 0 && Object.keys(panels).length === 0) {
          return html;
        }

        const script = `(function(){try{var L=${JSON.stringify(locales)},P=${JSON.stringify(panels)},u=[];var lr=localStorage.getItem("l8git-locale"),lng="de";if(lr){var lp=JSON.parse(lr);if(lp&&lp.state&&typeof lp.state.locale==="string"&&L[lp.state.locale])lng=lp.state.locale;}if(L[lng])u.push(L[lng]);var rr=localStorage.getItem("l8git-repo");if(rr){var rp=JSON.parse(rr);if(rp&&rp.state&&rp.state.activePath){var ur=localStorage.getItem("l8git-ui"),tab="history";if(ur){var up=JSON.parse(ur);if(up&&up.state&&typeof up.state.sidebarTab==="string")tab=up.state.sidebarTab;}var wr=localStorage.getItem("l8git-workspace-prefs"),wp=wr?JSON.parse(wr):null,layout=wp&&wp.state&&wp.state.shellLayout||"focus",keys=[tab];if((layout==="focus"||layout==="rail"&&!(wp.version>0))&&(tab==="commit"||tab==="history"))keys=["workspace",tab==="commit"?"commit":"inspect"];for(var k=0;k<keys.length;k++){var files=P[keys[k]]||[];for(var i=0;i<files.length;i++)if(u.indexOf(files[i])<0)u.push(files[i]);}}}if(!u.length)return;var f=document.createDocumentFragment();for(var j=0;j<u.length;j++){var l=document.createElement("link");l.rel="modulepreload";l.crossOrigin="";l.href=u[j];f.appendChild(l);}document.head.appendChild(f);}catch(_){}})();`;

        return html.replace("</head>", `    <script>${script}</script>\n  </head>`);
      },
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  // Only intentionally public configuration may enter the renderer.
  envPrefix: "L8GIT_PUBLIC_",
  plugins: [
    tanstackRouter({
      target: "react",
      autoCodeSplitting: true,
      // The memory router always starts at /. Avoid a serial route request before
      // the first frame; other pages remain split by the router.
      codeSplittingOptions: {
        splitBehavior: ({ routeId }) => routeId === "/" ? [] : undefined,
      },
      routeFileIgnorePattern: "settings-content",
    }),
    react(),
    tailwindcss(),
    startupModulePreloadPlugin(),
  ],

  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },

  json: {
    // Emit JSON.parse("...") for large locale bundles (~280 KB) for faster V8 parsing & lower bytecode RAM.
    stringify: true,
  },

  build: {
    manifest: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "startup", tags: ["$initial" as const], test: /node_modules/ },
            { name: "startup-app", tags: ["$initial" as const], test: (id: string) => id.includes("/src/") && !id.endsWith("/src/main.tsx") },
            { name: "lucide-icons", test: /node_modules\/lucide-react\/dist\/esm\/icons\// },
          ],
        },
      },
    },
  },

  worker: {
    format: "es",
  },

  optimizeDeps: {
    include: ["shiki", "@shikijs/langs", "@shikijs/themes"],
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
});
