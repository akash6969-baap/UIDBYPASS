import mongoose, { Schema, Model, Document } from "mongoose";

export interface IWhitelistedUid extends Document {
  uid: string;
  days: number;
  name: string;
  createdBy: string;
  createdAt: string;
}

const WhitelistedUidSchema: Schema<IWhitelistedUid> = new Schema(
  {
    uid: { type: String, required: true, unique: true, trim: true },
    days: { type: Number, required: true, default: 30 },
    name: { type: String, default: "Client", trim: true },
    createdBy: { type: String, default: "SYSTEM", trim: true },
    createdAt: { type: String, default: () => new Date().toLocaleDateString() },
  },
  { timestamps: false }
);

const WhitelistedUid: Model<IWhitelistedUid> =
  mongoose.models.WhitelistedUid ||
  mongoose.model<IWhitelistedUid>("WhitelistedUid", WhitelistedUidSchema);

export default WhitelistedUid;
