import { DeployFunction } from "hardhat-deploy/types";
import { HardhatRuntimeEnvironment } from "hardhat/types";

// Official Zama testnet confidential token (ERC-7984 wrapper over a mintable USDT mock), Sepolia.
const SEPOLIA_CUSDT_MOCK = "0x4E7B06D78965594eB5EF5414c357ca21E1554491";

const func: DeployFunction = async function (hre: HardhatRuntimeEnvironment) {
  const { deployer } = await hre.getNamedAccounts();
  const { deploy } = hre.deployments;

  let stakeToken = process.env.STAKE_TOKEN ?? "";
  if (!stakeToken) {
    if (hre.network.name === "sepolia") {
      stakeToken = SEPOLIA_CUSDT_MOCK;
    } else {
      const mock = await deploy("StakeTokenMock", { from: deployer, log: true });
      stakeToken = mock.address;
    }
  }

  const deployed = await deploy("Manifest", {
    from: deployer,
    args: [stakeToken],
    log: true,
    // Sepolia base fee is a few wei; the default estimate reserves far more test ETH than the deploy uses.
    ...(hre.network.name === "sepolia"
      ? { maxFeePerGas: "100000000", maxPriorityFeePerGas: "1000000", gasLimit: 24_000_000 }
      : {}),
  });

  console.log(`Manifest contract: `, deployed.address, `stake token: `, stakeToken);
};
export default func;
func.id = "deploy_manifest";
func.tags = ["Manifest"];
