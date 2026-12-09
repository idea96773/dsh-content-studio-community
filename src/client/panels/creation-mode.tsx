import { createContext, useContext } from 'react';

export interface CreationModeValue {
  studio: boolean;
  focusMode: boolean;
  setFocusMode: (next: boolean) => void;
  toggleFocusMode: () => void;
}

const DEFAULT_VALUE: CreationModeValue = {
  studio: false,
  focusMode: false,
  setFocusMode: () => undefined,
  toggleFocusMode: () => undefined,
};

export const CreationModeContext = createContext<CreationModeValue>(DEFAULT_VALUE);

export function useCreationMode(): CreationModeValue {
  return useContext(CreationModeContext);
}
