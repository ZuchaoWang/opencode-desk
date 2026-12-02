import { createTheme, type MantineColorsTuple } from "@mantine/core";

// A muted green, close to the low-fidelity mockup. Mantine's components use
// these shades; layout colors live in styles/global.css.
const deskGreen: MantineColorsTuple = [
  "#f0f6f2",
  "#e1ebe4",
  "#cfe0d6",
  "#b3cdbe",
  "#93b6a4",
  "#6f9a86",
  "#4f7f69",
  "#39765f",
  "#2c6350",
  "#225543",
];

const sansSerif = 'system-ui, -apple-system, "Segoe UI", "Noto Sans", sans-serif';

export const theme = createTheme({
  primaryColor: "desk",
  primaryShade: { light: 9, dark: 9 },
  autoContrast: true,
  colors: { desk: deskGreen },
  fontFamily: sansSerif,
  headings: {
    fontFamily: sansSerif,
    fontWeight: "650",
  },
  defaultRadius: "md",
  components: {
    Button: {
      defaultProps: { radius: "md" },
    },
    ActionIcon: {
      defaultProps: { variant: "subtle", color: "gray" },
    },
  },
});
