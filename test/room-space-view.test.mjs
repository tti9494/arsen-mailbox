import { expect, it, vi } from "vitest";
import { roomSpaceView, saveSpaceChoice } from "../public/js/workspace-view.js";

it("remembers explicit choices by room across remounts and failed storage writes", () => {
  const data=new Map();
  const storage={ getItem:key=>data.get(key) ?? null, setItem:(key,value)=>data.set(key,value) };
  vi.stubGlobal("window",{localStorage:storage});
  try {
    expect(roomSpaceView("first").open).toBeUndefined();
    saveSpaceChoice("first",{open:false});
    saveSpaceChoice("first",{format:"2d",orientation:"vertical"});
    expect(roomSpaceView("first")).toEqual({open:false,format:"2d",orientation:"vertical"});
    expect(roomSpaceView("second")).toEqual({});
    storage.setItem=()=>{throw Error("storage unavailable");};
    saveSpaceChoice("first",{open:true});
    expect(roomSpaceView("first")).toEqual({open:true,format:"2d",orientation:"vertical"});
    expect(roomSpaceView("second")).toEqual({});
  } finally { vi.unstubAllGlobals(); }
});
