"use strict";

const {randomUUID} = require("node:crypto");

function stampDietEpisodes(previous, next) {
 const oldBeds = Array.isArray(previous?.beds) ? previous.beds : [];
 const newBeds = Array.isArray(next?.beds) ? next.beds : [];
 const transfers = (Array.isArray(next?.bedMoves) ? next.bedMoves : [])
  .slice(Array.isArray(previous?.bedMoves) ? previous.bedMoves.length : 0);

 for (const bed of newBeds) {
  if (!bed || typeof bed !== "object") continue;
  delete bed.episodeId;
  if (bed.status !== "Ocupado" || typeof bed.rn !== "string" || !bed.rn.trim()) continue;
  const prior = oldBeds.find(old => old?.n === bed.n);
  const transfer = transfers.find(move => Number(move?.target) === bed.n);
  const source = transfer && oldBeds.find(old => old?.n === Number(transfer.origin));
  const released = source && newBeds.find(item => item?.n === source.n);
  if (prior?.status === "Livre" && source?.status === "Ocupado" &&
      source.rn === bed.rn && transfer.rn === bed.rn && released?.status === "Livre") {
   if (source.episodeId) bed.episodeId = source.episodeId;
   // Only a bed movement already validated by the server reaches this function.
   if(bed.episodeId)transfer.episodeId=bed.episodeId;
  } else if (prior?.status === "Ocupado" && prior.rn === bed.rn) {
   if (prior.episodeId) bed.episodeId = prior.episodeId;
  } else if (prior && (prior.status === "Livre" || prior.status === "Bloqueado")) {
   bed.episodeId = randomUUID();
  }
 }
 return newBeds.filter(bed => bed && typeof bed === "object")
  .map(bed => ({n:bed.n,status:bed.status,rn:bed.rn,episodeId:bed.episodeId ?? null}));
}

module.exports = {stampDietEpisodes};
