import { defineConfig } from "vite";

export default defineConfig({
  build: {
    // Mantém a logo dentro do bundle para o deploy direto não depender de
    // transferência binária separada.
    assetsInlineLimit: 700_000,
  },
});
