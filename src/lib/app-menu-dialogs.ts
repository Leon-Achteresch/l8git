import { create } from "zustand";

type AppMenuDialogs = {
  mounted: boolean;
  activityOpen: boolean;
  setActivityOpen: (activityOpen: boolean) => void;
};

export const useAppMenuDialogs = create<AppMenuDialogs>()((set) => ({
  mounted: false,
  activityOpen: false,
  setActivityOpen: (activityOpen) => set({ activityOpen }),
}));
